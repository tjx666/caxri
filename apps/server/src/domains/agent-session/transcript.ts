import { createHash } from 'node:crypto';

import type {
    AgentChatSnapshot,
    AgentSessionTranscript,
    AgentSessionTranscriptRow,
} from '@caxri/protocol';
import {
    CaxriError,
    isChatTerminal,
    isTopLevelProject,
    logEventCatalog,
    MAX_DELEGATION_TRANSCRIPT_PAGE_TEXT,
    MAX_DELEGATION_TRANSCRIPT_ROWS,
} from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';

import type { AgentEnvironment } from '../agents';
import type { DomainHandlers } from '../domain-services';
import type {
    PersistedCreatorDatabase,
    PersistedCreatorReaderOptions,
} from './persisted-transcript';
import {
    clipCreatorTranscriptText,
    PersistedCreatorTranscriptReader,
} from './persisted-transcript';

type TranscriptSource = 'live' | 'persisted';

interface AgentSessionTranscriptOptions {
    database: PersistedCreatorDatabase;
    /**
     * The Chat's in-memory projection, or `undefined` when this Server Core holds none. Never starts the Agent.
     */
    snapshot?: (terminalId: string) => Pick<AgentChatSnapshot, 'items' | 'historyId'> | undefined;
    agentChat?: {
        delegation: {
            snapshot: (
                terminalId: string,
            ) => Pick<AgentChatSnapshot, 'items' | 'historyId'> | undefined;
        };
    };
    environment?: AgentEnvironment;
    persisted?: Pick<
        PersistedCreatorReaderOptions,
        'now' | 'ttlMs' | 'maxRows' | 'maxRetainedChars' | 'loadPersisted'
    >;
    logger?: StructuredLogger;
}

interface Slice {
    source: TranscriptSource;
    scopeId: string;
    rows: AgentSessionTranscriptRow[];
    historyTruncated?: true;
}

/**
 * The discussion rows of a live Chat: user messages and Agent messages, oldest first. A steered message the Agent has
 * not taken in yet (`isAwaitingAgent`) is left out because Claude Code moves it only at the next model request; Caxri
 * settlement notices (`delegationNotice`) are harness wakes rather than user discussion and are left out too.
 */
function discussionRows(items: AgentChatSnapshot['items']): AgentSessionTranscriptRow[] {
    const rows: AgentSessionTranscriptRow[] = [];
    for (const item of items) {
        if (item.type === 'userMessage' && !item.isAwaitingAgent && !item.delegationNotice)
            rows.push({ id: item.id, role: 'user', ...clipCreatorTranscriptText(item.text) });
        else if (item.type === 'agentMessage')
            rows.push({
                id: item.id,
                role: 'agent',
                ...clipCreatorTranscriptText(item.text),
                ...(item.streaming && { streaming: true as const }),
            });
    }
    return rows;
}

/**
 * Binds a cursor to the Session, the read source (`live` vs `persisted`), the conversation/snapshot scope it was read
 * from, and the row it points at, in a fixed length whatever those IDs hold.
 */
function cursorDigest(
    sessionId: string,
    source: TranscriptSource,
    scopeId: string,
    rowId: string,
): string {
    return createHash('sha256')
        .update(`${sessionId}\0${source}\0${scopeId}\0${rowId}`)
        .digest('base64url')
        .slice(0, 22);
}

function encodeCursor(slice: Slice, sessionId: string, index: number): string {
    return `1.${index}.${cursorDigest(sessionId, slice.source, slice.scopeId, slice.rows[index].id)}`;
}

/**
 * The index a cursor points at, or `undefined` when it belongs to another Session, another source, an earlier history
 * or snapshot, or a row no longer at that position.
 */
function cursorIndex(slice: Slice, sessionId: string, value: string): number | undefined {
    const match = /^1\.(\d{1,6})\.([\w-]{22})$/u.exec(value);
    if (!match) return undefined;
    const index = Number(match[1]);
    const row = slice.rows.at(index);
    return row && cursorDigest(sessionId, slice.source, slice.scopeId, row.id) === match[2]
        ? index
        : undefined;
}

function rowLength(row: AgentSessionTranscriptRow): number {
    return row.text.length;
}

/**
 * One page of rows after `after`, within the row and text caps. A message still being written is returned but not
 * resumed after, so the next read returns it in full; a page that starts at it moves on, so it never repeats forever.
 */
function page(
    slice: Slice,
    session: { id: string; title?: string },
    after: string | undefined,
): AgentSessionTranscript {
    let from = 0;
    if (after !== undefined) {
        const index = cursorIndex(slice, session.id, after);
        if (index === undefined) return { status: 'unavailable', reason: 'cursor_invalid' };
        from = index + 1;
    }
    const rows: AgentSessionTranscriptRow[] = [];
    let text = 0;
    for (const row of slice.rows.slice(from)) {
        if (rows.length === MAX_DELEGATION_TRANSCRIPT_ROWS) break;
        const length = rowLength(row);
        if (rows.length > 0 && text + length > MAX_DELEGATION_TRANSCRIPT_PAGE_TEXT) break;
        rows.push(row);
        text += length;
    }
    const open = rows.findIndex((row) => row.streaming);
    const hasRest = from + rows.length < slice.rows.length;
    const isHolding = open > 0 || (open === 0 && !hasRest);
    const resumeAt = from + (isHolding ? open : rows.length) - 1;
    return {
        status: 'available',
        sessionId: session.id,
        ...(session.title && { title: session.title }),
        rows,
        hasMore: !isHolding && hasRest,
        ...(slice.historyTruncated && { historyTruncated: true as const }),
        ...(resumeAt >= 0 && { next: encodeCursor(slice, session.id, resumeAt) }),
    };
}

/**
 * Lets an Agent read the discussion of any visible Session in a top-level Project (open or archived), so it can check
 * its creating Session or any other Session without asking the user to paste context. Reads a loaded Chat from memory,
 * or falls back to a bounded persisted-history snapshot of the Session's bound native conversation (for unloaded or
 * archived Chats and for Terminal Agents alike); nothing here opens a Chat or starts its Agent. Hidden, non-top-level,
 * and missing Sessions are refused as `NOT_FOUND`.
 */
export function createAgentSessionTranscriptHandler({
    database,
    snapshot,
    agentChat,
    environment,
    persisted,
    logger,
}: AgentSessionTranscriptOptions): Pick<DomainHandlers, 'agent.session.transcriptInternal'> {
    const readProjection = snapshot ?? ((id: string) => agentChat?.delegation.snapshot(id));
    const persistedReader = new PersistedCreatorTranscriptReader({
        database,
        environment,
        ...persisted,
    });
    return {
        'agent.session.transcriptInternal': async (
            { callerTerminalId, principal, sessionId, after },
            signal,
        ) => {
            const caller = database.getTerminal(callerTerminalId);
            if (!caller || principal.kind !== 'agent')
                throw new CaxriError('FORBIDDEN', 'Reading a Session requires an authorized Agent');
            const session = database.getSession(sessionId);
            const project =
                session &&
                database
                    .listVisibleProjects()
                    .find((candidate) => candidate.id === session.projectId);
            if (!session || !project || !isTopLevelProject(project))
                throw new CaxriError('NOT_FOUND', 'Session not found');
            const startedAt = performance.now();
            const terminalId = session.primaryAgentTerminalId;
            const terminal = terminalId ? database.getTerminal(terminalId) : undefined;
            let source: TranscriptSource | null = null;
            let result: AgentSessionTranscript;
            if (!terminalId || !terminal) {
                result = { status: 'unavailable', reason: 'not_chat' };
            } else {
                const projection = isChatTerminal(terminal)
                    ? readProjection(terminalId)
                    : undefined;
                if (projection) {
                    source = 'live';
                    result = page(
                        {
                            source: 'live',
                            scopeId: projection.historyId ?? '',
                            rows: discussionRows(projection.items),
                        },
                        session,
                        after,
                    );
                } else {
                    const offline = await persistedReader.read(
                        sessionId,
                        terminalId,
                        after !== undefined,
                        signal,
                    );
                    if (offline.status === 'cursor_miss') {
                        result = { status: 'unavailable', reason: 'cursor_invalid' };
                    } else if (offline.status === 'unavailable') {
                        result = {
                            status: 'unavailable',
                            reason: isChatTerminal(terminal) ? 'projection_lost' : 'not_chat',
                        };
                    } else {
                        source = 'persisted';
                        result = page(
                            {
                                source: 'persisted',
                                scopeId: `${offline.snapshot.conversationId}\0${offline.snapshot.snapshotId}`,
                                rows: offline.snapshot.rows,
                                ...(offline.snapshot.historyTruncated && {
                                    historyTruncated: true as const,
                                }),
                            },
                            session,
                            after,
                        );
                    }
                }
            }
            const rows = result.status === 'available' ? result.rows : [];
            logger?.write('info', logEventCatalog.agentDelegation.creatorTranscriptRead, {
                fields: {
                    outcome: result.status,
                    reason: result.status === 'unavailable' ? result.reason : null,
                    source: result.status === 'available' ? source : null,
                    isResumed: after !== undefined,
                    rowCount: rows.length,
                    textLength: rows.reduce((total, row) => total + rowLength(row), 0),
                    isTruncated: rows.some((row) => row.truncated),
                    isHistoryTruncated:
                        result.status === 'available' && Boolean(result.historyTruncated),
                    hasMore: result.status === 'available' && result.hasMore,
                    durationMs: Math.round(performance.now() - startedAt),
                },
            });
            return result;
        },
    };
}
