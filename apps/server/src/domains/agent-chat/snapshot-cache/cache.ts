import { Buffer } from 'node:buffer';

import type { AgentChatItem, AgentChatPatchOperation, AgentChatSnapshot } from '@caxri/protocol';
import { agentChatSnapshotSchema } from '@caxri/protocol';

import type { CaxriDatabase, StoredAgentChatSnapshot } from '../../db';
import { chatStateStore } from '../chat-state-store';

const EPHEMERAL_SNAPSHOT_STATE_KEYS = new Set([
    'activeTurnId',
    'failure',
    'operation',
    'operationStartedAt',
    'promptSuggestion',
    'queue',
    'queueLength',
    'queuePaused',
    'queuePauseReason',
    'requests',
    'status',
    'tasks',
    'turnUsage',
    'usageGuard',
]);

/**
 * True when a patch batch changes durable Chat snapshot content rather than only live or ephemeral fields.
 */
export function shouldPersistSnapshot(operations: readonly AgentChatPatchOperation[]): boolean {
    return operations.some(
        (operation) =>
            operation.op !== 'state' ||
            Object.keys(operation.state).some((key) => !EPHEMERAL_SNAPSHOT_STATE_KEYS.has(key)),
    );
}

/**
 * Maximum recent timeline items kept in the persisted cold-open cache per Chat.
 */
export const MAX_PERSISTED_CHAT_ITEMS = 80;

/**
 * Maximum serialized UTF-8 payload size persisted per Chat (`agent_chat_snapshots.snapshot_json`).
 */
export const MAX_PERSISTED_CHAT_SNAPSHOT_BYTES = 256 * 1024;

/**
 * Debounce window for writing settled snapshot updates after patches apply.
 */
const SNAPSHOT_PERSIST_DEBOUNCE_MS = 1_000;

function settleItemForCache(item: AgentChatItem): AgentChatItem {
    if ((item.type === 'agentMessage' || item.type === 'reasoning') && item.streaming)
        return { ...item, streaming: false };
    return item;
}

function buildPersistedSnapshot(
    snapshot: AgentChatSnapshot,
    items: readonly AgentChatItem[],
    isTruncated: boolean,
): AgentChatSnapshot {
    const turnIds = new Set<string>();
    for (const item of items) if (item.turnId !== undefined) turnIds.add(item.turnId);
    const turns = snapshot.turns.filter((turn) => turnIds.has(turn.id));
    return {
        terminalId: snapshot.terminalId,
        revision: 0,
        status: 'stopped',
        ...(snapshot.historyId !== undefined && { historyId: snapshot.historyId }),
        items: [...items],
        turns,
        requests: [],
        truncated: isTruncated,
        ...(snapshot.plan !== undefined && { plan: snapshot.plan }),
        ...(snapshot.goal !== undefined && { goal: snapshot.goal }),
        ...(snapshot.goalUsage !== undefined && { goalUsage: snapshot.goalUsage }),
        ...(snapshot.model !== undefined && { model: snapshot.model }),
        ...(snapshot.effort !== undefined && { effort: snapshot.effort }),
        ...(snapshot.ultracode !== undefined && { ultracode: snapshot.ultracode }),
        ...(snapshot.fast !== undefined && { fast: snapshot.fast }),
        ...(snapshot.customChoice !== undefined && { customChoice: snapshot.customChoice }),
        ...(snapshot.permissionMode !== undefined && { permissionMode: snapshot.permissionMode }),
        ...(snapshot.planMode !== undefined && { planMode: snapshot.planMode }),
        ...(snapshot.models !== undefined && { models: snapshot.models }),
        ...(snapshot.commands !== undefined && { commands: snapshot.commands }),
        ...(snapshot.mcpServers !== undefined && { mcpServers: snapshot.mcpServers }),
        ...(snapshot.usage !== undefined && { usage: snapshot.usage }),
        ...(snapshot.idleCompactionHold !== undefined && {
            idleCompactionHold: snapshot.idleCompactionHold,
        }),
        ...(snapshot.awayRecap !== undefined && { awayRecap: snapshot.awayRecap }),
    };
}

/**
 * Serializes a settled Chat snapshot's bounded tail for instant cold reopen. Returns `undefined` while a turn is
 * active, when the Chat has no items, or when even the newest single item exceeds the byte budget.
 */
export function serializeChatTailSnapshot(snapshot: AgentChatSnapshot): string | undefined {
    if (snapshot.activeTurnId !== undefined || snapshot.items.length === 0) return undefined;
    let items = snapshot.items.slice(-MAX_PERSISTED_CHAT_ITEMS).map(settleItemForCache);
    let truncated = snapshot.truncated || items.length < snapshot.items.length;
    while (items.length > 0) {
        const json = JSON.stringify(buildPersistedSnapshot(snapshot, items, truncated));
        if (Buffer.byteLength(json, 'utf8') <= MAX_PERSISTED_CHAT_SNAPSHOT_BYTES) return json;
        const dropCount = items.length > 1 ? Math.max(1, Math.floor(items.length / 4)) : 1;
        items = items.slice(dropCount);
        truncated = true;
    }
    return undefined;
}

/**
 * Parses and validates a persisted tail snapshot, failing open (`undefined`) on missing rows, mismatched Agent Session
 * or Terminal IDs, corrupt JSON, or schema mismatches. Strips all transient/live state and forces `status: 'stopped'`.
 */
export function parseCachedChatSnapshot(
    raw: StoredAgentChatSnapshot | undefined,
    expectedAgentSessionId: string | undefined,
    terminalId: string,
): AgentChatSnapshot | undefined {
    if (!raw || !expectedAgentSessionId || raw.agentSessionId !== expectedAgentSessionId)
        return undefined;
    let json: unknown;
    try {
        json = JSON.parse(raw.snapshotJson);
    } catch {
        return undefined;
    }
    const parsed = agentChatSnapshotSchema.safeParse(json);
    if (!parsed.success || parsed.data.terminalId !== terminalId) return undefined;
    const settledItems = parsed.data.items.map(settleItemForCache);
    return buildPersistedSnapshot(parsed.data, settledItems, parsed.data.truncated);
}

/**
 * Manages debounced and explicit writes/invalidations of `agent_chat_snapshots` across Chat lifecycles.
 */
export class ChatSnapshotPersister {
    private readonly timers = new Map<string, NodeJS.Timeout>();

    constructor(private readonly database: CaxriDatabase) {}

    private persist(terminalId: string, snapshot: AgentChatSnapshot): void {
        const agentSessionId = this.database.getTerminal(terminalId)?.agentSessionId;
        if (!agentSessionId) return;
        const json = serializeChatTailSnapshot(snapshot);
        if (!json) return;
        chatStateStore(this.database).snapshots.save(terminalId, agentSessionId, json);
    }

    load(terminalId: string): AgentChatSnapshot | undefined {
        const terminal = this.database.getTerminal(terminalId);
        if (!terminal?.agentSessionId) return undefined;
        return parseCachedChatSnapshot(
            chatStateStore(this.database).snapshots.get(terminalId),
            terminal.agentSessionId,
            terminalId,
        );
    }

    schedule(terminalId: string, getSnapshot: () => AgentChatSnapshot | undefined): void {
        if (this.timers.has(terminalId)) return;
        const timer = setTimeout(() => {
            this.timers.delete(terminalId);
            const snapshot = getSnapshot();
            if (snapshot) this.persist(terminalId, snapshot);
        }, SNAPSHOT_PERSIST_DEBOUNCE_MS);
        timer.unref();
        this.timers.set(terminalId, timer);
    }

    flush(terminalId: string, snapshot: AgentChatSnapshot | undefined): void {
        this.cancel(terminalId);
        if (snapshot) this.persist(terminalId, snapshot);
    }

    flushAll(entries: Iterable<[string, { projection: { snapshot: AgentChatSnapshot } }]>): void {
        for (const [terminalId, state] of entries)
            this.flush(terminalId, state.projection.snapshot);
    }

    cancel(terminalId: string): void {
        const timer = this.timers.get(terminalId);
        if (!timer) return;
        clearTimeout(timer);
        this.timers.delete(terminalId);
    }

    cancelAll(): void {
        for (const timer of this.timers.values()) clearTimeout(timer);
        this.timers.clear();
    }

    delete(terminalId: string): void {
        this.cancel(terminalId);
        chatStateStore(this.database).snapshots.remove(terminalId);
    }
}
