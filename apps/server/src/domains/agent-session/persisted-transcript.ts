import { createHash, randomUUID } from 'node:crypto';

import type { AgentSessionTranscriptRow } from '@caxri/protocol';
import { isChatTerminal, MAX_DELEGATION_TRANSCRIPT_ROW_TEXT } from '@caxri/protocol';
import { AsyncSemaphore } from '@caxri/system';

import type {
    AgentEnvironment,
    AgentTranscriptIdentity,
    TranscriptConversationMessage,
} from '../agents';
import {
    antigravityConversationPath,
    boundAgentIdentity,
    defaultAgentEnvironment,
    locateAgentTranscript,
    readAntigravityVisibleMessages,
    readTranscriptConversation,
} from '../agents';
import type { CaxriDatabase } from '../db';

/**
 * Bounded retention for one persisted creator-discussion snapshot. Kept well below the raw file ceiling so offline
 * pagination never retains unbounded history in memory.
 */
const MAX_PERSISTED_ROWS = 400;
const MAX_PERSISTED_RETAINED_CHARS = 512 * 1024;
const SNAPSHOT_TTL_MS = 60_000;
const MAX_CACHED_SNAPSHOTS = 16;
const MAX_CONCURRENT_SCANS = 2;

export interface PersistedCreatorSnapshot {
    snapshotId: string;
    conversationId: string;
    rows: AgentSessionTranscriptRow[];
    historyTruncated: boolean;
}

export type PersistedCreatorReadResult =
    | { status: 'ok'; snapshot: PersistedCreatorSnapshot }
    | { status: 'unavailable' }
    | { status: 'cursor_miss' };

interface CachedSnapshot extends PersistedCreatorSnapshot {
    expiresAt: number;
}

export type PersistedCreatorDatabase = Pick<
    CaxriDatabase,
    'getSession' | 'getTerminal' | 'getProject'
> & {
    agentDelegations?: {
        noticeDeliveries: Pick<CaxriDatabase['agentDelegations']['noticeDeliveries'], 'delivered'>;
    };
};

export interface PersistedCreatorReaderOptions {
    database: PersistedCreatorDatabase;
    environment?: AgentEnvironment;
    now?: () => number;
    ttlMs?: number;
    maxRows?: number;
    maxRetainedChars?: number;
    /**
     * Optional override for tests to inject persisted reads without touching the host filesystem.
     */
    loadPersisted?: (
        terminalId: string,
        identity: AgentTranscriptIdentity,
        signal: AbortSignal | undefined,
    ) => Promise<
        { messages: readonly TranscriptConversationMessage[]; isTruncated: boolean } | undefined
    >;
}

/**
 * Keeps the head of a message up to `MAX_DELEGATION_TRANSCRIPT_ROW_TEXT` code points, so a surrogate pair is never
 * split.
 */
export function clipCreatorTranscriptText(text: string): { text: string; truncated?: true } {
    if (text.length <= MAX_DELEGATION_TRANSCRIPT_ROW_TEXT) return { text };
    const characters = Array.from(text);
    if (characters.length <= MAX_DELEGATION_TRANSCRIPT_ROW_TEXT) return { text };
    return {
        text: characters.slice(0, MAX_DELEGATION_TRANSCRIPT_ROW_TEXT).join(''),
        truncated: true,
    };
}

function noticeDigest(text: string): string {
    return createHash('sha256').update(text.trim()).digest('hex');
}

function cacheKey(
    sessionId: string,
    terminalId: string,
    identity: AgentTranscriptIdentity,
): string {
    return `${sessionId}\0${terminalId}\0${identity.provider}\0${identity.agentSessionId}`;
}

function isSameIdentity(
    left: AgentTranscriptIdentity | undefined,
    right: AgentTranscriptIdentity,
): boolean {
    return left?.provider === right.provider && left.agentSessionId === right.agentSessionId;
}

type InFlightOutcome =
    { ok: true; snapshot: PersistedCreatorSnapshot | undefined } | { ok: false; error: unknown };

/**
 * Races an awaited shared scan against one caller's abort signal without cancelling the underlying scan for coalesced
 * sibling callers.
 */
async function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (!signal) return promise;
    signal.throwIfAborted();
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () =>
            reject(
                signal.reason instanceof Error
                    ? signal.reason
                    : new DOMException('Aborted', 'AbortError'),
            );
        signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
        return await Promise.race([promise, aborted]);
    } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
    }
}

/**
 * Reads and briefly caches bounded visible-message snapshots of an unloaded creator Chat's persisted native
 * conversation, without starting the Agent or writing temporary files.
 *
 * - First-page reads reuse a non-expired cached snapshot or perform one bounded scan under a small concurrency limit.
 * - Resumed reads (`isResumed: true`) only validate against a still-cached snapshot for the current binding; an expired
 *   or changed binding fails closed as `cursor_miss` instead of re-scanning into shifted row indices.
 * - Every async read re-verifies the Terminal's `boundAgentIdentity` after completion so a concurrent conversation reset
 *   or switch can never return or cache stale messages.
 */
export class PersistedCreatorTranscriptReader {
    private readonly cache = new Map<string, CachedSnapshot>();
    private readonly inFlight = new Map<string, Promise<InFlightOutcome>>();
    private readonly scans = new AsyncSemaphore(MAX_CONCURRENT_SCANS);
    private readonly environment: AgentEnvironment;
    private readonly now: () => number;
    private readonly ttlMs: number;
    private readonly maxRows: number;
    private readonly maxRetainedChars: number;

    constructor(private readonly options: PersistedCreatorReaderOptions) {
        this.environment = options.environment ?? defaultAgentEnvironment();
        this.now = options.now ?? Date.now;
        this.ttlMs = options.ttlMs ?? SNAPSHOT_TTL_MS;
        this.maxRows = options.maxRows ?? MAX_PERSISTED_ROWS;
        this.maxRetainedChars = options.maxRetainedChars ?? MAX_PERSISTED_RETAINED_CHARS;
    }

    private isStillBound(
        sessionId: string,
        terminalId: string,
        identity: AgentTranscriptIdentity,
    ): boolean {
        const creator = this.options.database.getSession(sessionId);
        const terminal = this.options.database.getTerminal(terminalId);
        if (!creator || !terminal || creator.primaryAgentTerminalId !== terminalId) return false;
        if (!isChatTerminal(terminal)) return false;
        return isSameIdentity(
            boundAgentIdentity(this.options.database as CaxriDatabase, terminalId),
            identity,
        );
    }

    private getCached(key: string): CachedSnapshot | undefined {
        const entry = this.cache.get(key);
        if (!entry) return undefined;
        if (entry.expiresAt <= this.now()) {
            this.cache.delete(key);
            return undefined;
        }
        return entry;
    }

    private storeCached(key: string, snapshot: PersistedCreatorSnapshot): void {
        const now = this.now();
        for (const [existingKey, existing] of this.cache)
            if (existing.expiresAt <= now) this.cache.delete(existingKey);
        this.cache.delete(key);
        this.cache.set(key, { ...snapshot, expiresAt: now + this.ttlMs });
        while (this.cache.size > MAX_CACHED_SNAPSHOTS) {
            const oldest = this.cache.keys().next().value;
            if (oldest === undefined) break;
            this.cache.delete(oldest);
        }
    }

    private isDeliveredSettlementNotice(terminalId: string, text: string): boolean {
        return (
            this.options.database.agentDelegations?.noticeDeliveries.delivered(
                terminalId,
                noticeDigest(text),
            ) !== undefined
        );
    }

    private buildRows(
        terminalId: string,
        messages: readonly TranscriptConversationMessage[],
        isSourceTruncated: boolean,
    ): { rows: AgentSessionTranscriptRow[]; historyTruncated: boolean } {
        const filtered = messages.filter(
            (message) =>
                !(
                    message.role === 'user' &&
                    this.isDeliveredSettlementNotice(terminalId, message.text)
                ),
        );
        const isDroppedForRows = filtered.length > this.maxRows;
        const kept = isDroppedForRows ? filtered.slice(filtered.length - this.maxRows) : filtered;
        const rows: AgentSessionTranscriptRow[] = kept.map((message, index) => ({
            id: `p-${index}`,
            role: message.role === 'user' ? 'user' : 'agent',
            ...clipCreatorTranscriptText(message.text),
        }));
        return { rows, historyTruncated: isSourceTruncated || isDroppedForRows };
    }

    private async loadNativeMessages(
        terminalId: string,
        identity: AgentTranscriptIdentity,
        signal: AbortSignal | undefined,
    ): Promise<
        { messages: readonly TranscriptConversationMessage[]; isTruncated: boolean } | undefined
    > {
        if (this.options.loadPersisted)
            return this.options.loadPersisted(terminalId, identity, signal);
        if (identity.provider === 'antigravity') {
            signal?.throwIfAborted();
            const result = readAntigravityVisibleMessages(
                antigravityConversationPath(this.environment, identity.agentSessionId),
                { maxMessages: this.maxRows, maxRetainedChars: this.maxRetainedChars },
            );
            return result && { messages: result.messages, isTruncated: result.isTruncated };
        }
        const location = await locateAgentTranscript(
            this.options.database as CaxriDatabase,
            terminalId,
            this.environment,
            signal,
        );
        if (!location) return undefined;
        const conversation = await readTranscriptConversation(location, this.maxRetainedChars, {
            signal,
        });
        return {
            messages: conversation.messages,
            isTruncated: conversation.isTailOnly || conversation.omittedMessageCount > 0,
        };
    }

    async read(
        sessionId: string,
        terminalId: string,
        isResumed: boolean,
        signal?: AbortSignal,
    ): Promise<PersistedCreatorReadResult> {
        const identity = boundAgentIdentity(this.options.database as CaxriDatabase, terminalId);
        if (!identity) return { status: isResumed ? 'cursor_miss' : 'unavailable' };
        const key = cacheKey(sessionId, terminalId, identity);
        const cached = this.getCached(key);
        if (cached) return { status: 'ok', snapshot: cached };
        // A cursor only stays valid while the exact persisted snapshot it was issued from is still cached.
        if (isResumed) return { status: 'cursor_miss' };

        signal?.throwIfAborted();
        let pending = this.inFlight.get(key);
        if (!pending) {
            const load = async (): Promise<InFlightOutcome> => {
                try {
                    const snapshot = await this.scans.run(async () => {
                        const loaded = await this.loadNativeMessages(
                            terminalId,
                            identity,
                            undefined,
                        );
                        if (!loaded || !this.isStillBound(sessionId, terminalId, identity)) return;
                        const { rows, historyTruncated } = this.buildRows(
                            terminalId,
                            loaded.messages,
                            loaded.isTruncated,
                        );
                        if (rows.length === 0) return;
                        const next: PersistedCreatorSnapshot = {
                            snapshotId: randomUUID(),
                            conversationId: identity.agentSessionId,
                            rows,
                            historyTruncated,
                        };
                        this.storeCached(key, next);
                        return next;
                    });
                    return { ok: true, snapshot };
                } catch (error) {
                    return { ok: false, error };
                } finally {
                    this.inFlight.delete(key);
                }
            };
            pending = load();
            this.inFlight.set(key, pending);
        }
        const outcome = await raceWithSignal(pending, signal);
        if (!outcome.ok) throw outcome.error;
        if (!outcome.snapshot || !this.isStillBound(sessionId, terminalId, identity))
            return { status: 'unavailable' };
        return { status: 'ok', snapshot: outcome.snapshot };
    }
}
