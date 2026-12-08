import { createHash } from 'node:crypto';

import type {
    AgentChatSnapshot,
    AgentSessionTranscript,
    AgentSessionTranscriptRow,
} from '@caxri/protocol';
import {
    CaxriError,
    isChatTerminal,
    logEventCatalog,
    MAX_DELEGATION_TRANSCRIPT_PAGE_TEXT,
    MAX_DELEGATION_TRANSCRIPT_ROW_TEXT,
    MAX_DELEGATION_TRANSCRIPT_ROWS,
} from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';

import type { CaxriDatabase } from '../db';
import type { DomainHandlers } from '../domain-services';

interface AgentSessionTranscriptOptions {
    database: Pick<CaxriDatabase, 'getSession' | 'getTerminal'>;
    /**
     * The Chat's in-memory projection, or `undefined` when this Server Core holds none. Never starts the Agent.
     */
    snapshot: (terminalId: string) => Pick<AgentChatSnapshot, 'items' | 'historyId'> | undefined;
    logger?: StructuredLogger;
}

interface Slice {
    rows: AgentSessionTranscriptRow[];
    historyId: string;
}

/**
 * Keeps the head of a message up to `MAX_DELEGATION_TRANSCRIPT_ROW_TEXT` code points, so a surrogate pair is never
 * split.
 */
function clip(text: string): { text: string; truncated?: true } {
    if (text.length <= MAX_DELEGATION_TRANSCRIPT_ROW_TEXT) return { text };
    const characters = Array.from(text);
    if (characters.length <= MAX_DELEGATION_TRANSCRIPT_ROW_TEXT) return { text };
    return {
        text: characters.slice(0, MAX_DELEGATION_TRANSCRIPT_ROW_TEXT).join(''),
        truncated: true,
    };
}

/**
 * The discussion rows of a Chat: user messages and Agent messages, oldest first. A steered message the Agent has not
 * taken in yet (`isAwaitingAgent`) is left out, because Claude Code moves it to its real place only at the next model
 * request, and a row built from it now would shift under a cursor already issued past it.
 */
function discussionRows(items: AgentChatSnapshot['items']): AgentSessionTranscriptRow[] {
    const rows: AgentSessionTranscriptRow[] = [];
    for (const item of items) {
        if (item.type === 'userMessage' && !item.isAwaitingAgent)
            rows.push({ id: item.id, role: 'user', ...clip(item.text) });
        else if (item.type === 'agentMessage')
            rows.push({
                id: item.id,
                role: 'agent',
                ...clip(item.text),
                ...(item.streaming && { streaming: true as const }),
            });
    }
    return rows;
}

/**
 * Binds a cursor to the Session, the Chat history it was read from (a reset conversation starts a new one), and the row
 * it points at, in a fixed length whatever those IDs hold.
 */
function cursorDigest(sessionId: string, historyId: string, rowId: string): string {
    return createHash('sha256')
        .update(`${sessionId}\0${historyId}\0${rowId}`)
        .digest('base64url')
        .slice(0, 22);
}

function encodeCursor(slice: Slice, sessionId: string, index: number): string {
    return `1.${index}.${cursorDigest(sessionId, slice.historyId, slice.rows[index].id)}`;
}

/**
 * The index a cursor points at, or `undefined` when it belongs to another Session, an earlier history, or a row no
 * longer at that position (the Chat dropped older items from its kept window).
 */
function cursorIndex(slice: Slice, sessionId: string, value: string): number | undefined {
    const match = /^1\.(\d{1,6})\.([\w-]{22})$/u.exec(value);
    if (!match) return undefined;
    const index = Number(match[1]);
    const row = slice.rows.at(index);
    return row && cursorDigest(sessionId, slice.historyId, row.id) === match[2] ? index : undefined;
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
        ...(resumeAt >= 0 && { next: encodeCursor(slice, session.id, resumeAt) }),
    };
}

/**
 * Lets an Agent read the discussion of the Session that created its own Session (`createdBySessionId`), so a task brief
 * that leaves something out can be checked against what the user and the creating Agent actually said. The creator's
 * primary Agent Chat is read from the projection already in memory; nothing here opens the Chat or starts its Agent.
 * Any other Session, the caller's own included, is `NOT_FOUND`: this is a read of the one conversation that led to the
 * caller's task, not a general way to read the user's Sessions.
 */
export function createAgentSessionTranscriptHandler({
    database,
    snapshot,
    logger,
}: AgentSessionTranscriptOptions): Pick<DomainHandlers, 'agent.session.transcriptInternal'> {
    return {
        'agent.session.transcriptInternal': ({ callerTerminalId, principal, sessionId, after }) => {
            const caller = database.getTerminal(callerTerminalId);
            if (!caller || principal.kind !== 'agent')
                throw new CaxriError('FORBIDDEN', 'Reading a Session requires an authorized Agent');
            const own = database.getSession(caller.sessionId);
            const creator = database.getSession(sessionId);
            if (!creator || own?.createdBySessionId !== sessionId)
                throw new CaxriError(
                    'NOT_FOUND',
                    'Session not found; only the Session that created yours can be read',
                );
            const startedAt = performance.now();
            const terminalId = creator.primaryAgentTerminalId;
            const terminal = terminalId ? database.getTerminal(terminalId) : undefined;
            const projection =
                terminalId && terminal && isChatTerminal(terminal)
                    ? snapshot(terminalId)
                    : undefined;
            const result: AgentSessionTranscript =
                !terminal || !isChatTerminal(terminal)
                    ? { status: 'unavailable', reason: 'not_chat' }
                    : !projection
                      ? { status: 'unavailable', reason: 'projection_lost' }
                      : page(
                            {
                                rows: discussionRows(projection.items),
                                historyId: projection.historyId ?? '',
                            },
                            creator,
                            after,
                        );
            const rows = result.status === 'available' ? result.rows : [];
            logger?.write('info', logEventCatalog.agentDelegation.creatorTranscriptRead, {
                fields: {
                    outcome: result.status,
                    reason: result.status === 'unavailable' ? result.reason : null,
                    isResumed: after !== undefined,
                    rowCount: rows.length,
                    textLength: rows.reduce((total, row) => total + rowLength(row), 0),
                    isTruncated: rows.some((row) => row.truncated),
                    hasMore: result.status === 'available' && result.hasMore,
                    durationMs: Math.round(performance.now() - startedAt),
                },
            });
            return result;
        },
    };
}
