import type { AgentChatItem, AgentChatSnapshot } from '@caxri/protocol';
import { MOBILE_AGENT_CHAT_CLIP_MARKER, MOBILE_AGENT_CHAT_FIELD_MAX_LENGTH } from '@caxri/protocol';

import { MobileGatewayRequestError } from '../../connection/mobile-gateway-errors';

export type AgentChatHydrationFailureReason = 'failed' | 'tooLong' | 'unavailable';

/**
 * Settled hydration result for a Chat item whose text was tail-clipped by `clipAgentChatItemForMobile`. `sourceText`
 * pins the clipped text the entry applies to so a later change to the item invalidates stale results.
 */
export type AgentChatHydratedEntry =
    | { status: 'loaded'; text: string; sourceText: string }
    | { status: 'failed'; reason: AgentChatHydrationFailureReason; sourceText: string };

/**
 * What the row above a still-clipped message shows while the phone loads its beginning or cannot reach it.
 */
export type AgentChatClippedNoticeState =
    | { kind: 'loading' }
    | { kind: 'offline' }
    | { kind: 'failed'; canRetry: boolean; reason: AgentChatHydrationFailureReason };

export type HydratableAgentChatItem = Extract<
    AgentChatItem,
    { type: 'agentMessage' | 'userMessage' }
>;

/**
 * Maximum concurrent `mobile.agentChat.readMessage` reads per Chat so older long messages do not crowd the relay.
 */
export const MAX_CONCURRENT_MESSAGE_HYDRATIONS = 2;

/**
 * Whether `item` is a settled message whose head was cut by `clipAgentChatItemForMobile`. Streaming replies wait until
 * they finish so `readWholeMessage` never races incremental `appendText` deltas. Short messages that happen to start
 * with `…` stay untouched because `keepTail` only clips text longer than `MOBILE_AGENT_CHAT_FIELD_MAX_LENGTH`.
 */
export function shouldHydrateAgentChatMessage(
    item: AgentChatItem,
): item is HydratableAgentChatItem {
    if (item.type !== 'agentMessage' && item.type !== 'userMessage') return false;
    if (item.type === 'agentMessage' && item.streaming === true) return false;
    return (
        item.text.startsWith(MOBILE_AGENT_CHAT_CLIP_MARKER) &&
        item.text.length > MOBILE_AGENT_CHAT_FIELD_MAX_LENGTH
    );
}

/**
 * Maps a `mobile.agentChat.readMessage` failure to whether it can be retried later (`failed`) or is permanent for this
 * snapshot (`unavailable` when the message left Server Core's projection, `tooLong` over the Server's 256 KiB bound).
 */
export function classifyAgentChatHydrationError(error: unknown): AgentChatHydrationFailureReason {
    if (error instanceof MobileGatewayRequestError) {
        if (error.code === 'NOT_FOUND') return 'unavailable';
        if (error.code === 'VALIDATION') return 'tooLong';
    }
    return 'failed';
}

/**
 * Picks up to `maxConcurrent` clipped messages to hydrate next, newest first so the reply the reader is looking at
 * fills in before older history.
 */
export function selectAgentChatMessagesToHydrate(
    snapshot: AgentChatSnapshot | undefined,
    entries: ReadonlyMap<string, AgentChatHydratedEntry>,
    inFlight: ReadonlyMap<string, string>,
    maxConcurrent: number = MAX_CONCURRENT_MESSAGE_HYDRATIONS,
): Array<{ id: string; sourceText: string }> {
    if (!snapshot || maxConcurrent <= 0) return [];
    let slots = maxConcurrent - inFlight.size;
    if (slots <= 0) return [];
    const selected: Array<{ id: string; sourceText: string }> = [];
    for (let index = snapshot.items.length - 1; index >= 0 && slots > 0; index -= 1) {
        const item = snapshot.items[index];
        if (!shouldHydrateAgentChatMessage(item)) continue;
        if (inFlight.get(item.id) === item.text) continue;
        const entry = entries.get(item.id);
        if (entry?.sourceText === item.text) continue;
        selected.push({ id: item.id, sourceText: item.text });
        slots -= 1;
    }
    return selected;
}

/**
 * Replaces clipped item text in `snapshot` with hydrated full text where available, returning the same snapshot and
 * item object references when nothing changed so timeline stabilization keeps untouched rows memoized.
 */
export function applyHydratedAgentChatMessages(
    snapshot: AgentChatSnapshot | undefined,
    entries: ReadonlyMap<string, AgentChatHydratedEntry>,
): AgentChatSnapshot | undefined {
    if (!snapshot || entries.size === 0) return snapshot;
    const items = snapshot.items.map((item) => {
        if (item.type !== 'agentMessage' && item.type !== 'userMessage') return item;
        const entry = entries.get(item.id);
        if (
            entry?.status !== 'loaded' ||
            entry.sourceText !== item.text ||
            entry.text === item.text
        )
            return item;
        return { ...item, text: entry.text };
    });
    return items.some((item, index) => item !== snapshot.items[index])
        ? { ...snapshot, items }
        : snapshot;
}

/**
 * Notice state for each still-clipped message in `snapshot`, keyed by item id. Returns `undefined` when every message
 * in the snapshot is already full, so callers keep a stable prop reference on ordinary Chats.
 */
export function agentChatClippedNotices(
    snapshot: AgentChatSnapshot | undefined,
    entries: ReadonlyMap<string, AgentChatHydratedEntry>,
    isLive: boolean,
): ReadonlyMap<string, AgentChatClippedNoticeState> | undefined {
    if (!snapshot) return undefined;
    let notices: Map<string, AgentChatClippedNoticeState> | undefined;
    for (const item of snapshot.items) {
        if (!shouldHydrateAgentChatMessage(item)) continue;
        const entry = entries.get(item.id);
        if (entry?.status === 'loaded' && entry.sourceText === item.text) continue;
        notices ??= new Map();
        if (entry?.status === 'failed' && entry.sourceText === item.text) {
            notices.set(item.id, {
                kind: 'failed',
                canRetry: entry.reason === 'failed',
                reason: entry.reason,
            });
        } else if (!isLive) {
            notices.set(item.id, { kind: 'offline' });
        } else {
            notices.set(item.id, { kind: 'loading' });
        }
    }
    return notices;
}

/**
 * Drops retryable failures so a reconnect automatically attempts to load their full text again. Permanent failures
 * (`unavailable`, `tooLong`) stay put.
 */
export function clearRetryableHydrationFailures(
    entries: ReadonlyMap<string, AgentChatHydratedEntry>,
): ReadonlyMap<string, AgentChatHydratedEntry> {
    let isChanged = false;
    const next = new Map<string, AgentChatHydratedEntry>();
    for (const [id, entry] of entries) {
        if (entry.status === 'failed' && entry.reason === 'failed') {
            isChanged = true;
            continue;
        }
        next.set(id, entry);
    }
    return isChanged ? next : entries;
}

/**
 * Drops cached entries for items that left the snapshot or whose clipped text changed, keeping memory bounded across
 * rewinds and long sessions.
 */
export function pruneHydratedEntries(
    entries: ReadonlyMap<string, AgentChatHydratedEntry>,
    snapshot: AgentChatSnapshot | undefined,
): ReadonlyMap<string, AgentChatHydratedEntry> {
    if (entries.size === 0) return entries;
    if (!snapshot) return new Map();
    const textById = new Map<string, string>();
    for (const item of snapshot.items) {
        if (item.type === 'agentMessage' || item.type === 'userMessage') {
            textById.set(item.id, item.text);
        }
    }
    let isChanged = false;
    const next = new Map<string, AgentChatHydratedEntry>();
    for (const [id, entry] of entries) {
        if (textById.get(id) === entry.sourceText) {
            next.set(id, entry);
        } else {
            isChanged = true;
        }
    }
    return isChanged ? next : entries;
}
