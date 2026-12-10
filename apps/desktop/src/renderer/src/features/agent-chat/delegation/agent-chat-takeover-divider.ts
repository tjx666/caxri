import type { DelegationControlChange } from '@caxri/protocol';

import type { AgentChatTimelineEntry } from '../transcript/agent-chat-timeline';
import { agentChatTimelineEntryKey } from '../transcript/agent-chat-timeline';

/**
 * When an entry's first item arrived, or `undefined` when it has none to tell. A folded turn answers for its first
 * child; a stopped turn's empty fold row and the artifacts after a reply carry no time of their own and are skipped.
 */
function entryTime(entry: AgentChatTimelineEntry): number | undefined {
    switch (entry.kind) {
        case 'item': {
            return entry.item.createdAt;
        }
        case 'work': {
            return entry.items[0]?.createdAt;
        }
        case 'turn': {
            for (const child of entry.entries) {
                const time = entryTime(child);
                if (time !== undefined) return time;
            }
            return undefined;
        }
        case 'artifacts': {
            return undefined;
        }
    }
}

/**
 * Whether the entry has no item to date (an empty stopped-turn row, or artifacts), so it neither proves nor disproves
 * that the takeover came before it.
 */
function isUndated(entry: AgentChatTimelineEntry): boolean {
    return entry.kind === 'artifacts' || (entry.kind === 'turn' && entry.entries.length === 0);
}

/**
 * The key of the entry the "You took over" divider goes before: the first entry that arrived at or after the takeover.
 * It never guesses: when an entry before that point has no time (a replayed history carries none), when the only
 * earlier items were never read back (`isHistoryComplete` false and the first entry is already after the takeover, so
 * the takeover may sit in the part not loaded), or when nothing arrived since (Stop or Rewind with no output yet), it
 * is `undefined` and no divider shows. The composer's origin row already says who holds the Session now, so a marker
 * pinned below the newest entry would only restate it, and read as a takeover that just happened.
 */
export function takeoverDividerPlacement(
    timeline: readonly AgentChatTimelineEntry[],
    takenOverAt: number,
    isHistoryComplete: boolean,
): string | undefined {
    let isFirst = true;
    for (const entry of timeline) {
        if (isUndated(entry)) continue;
        const time = entryTime(entry);
        if (time === undefined) return undefined;
        if (time >= takenOverAt)
            return isFirst && !isHistoryComplete ? undefined : agentChatTimelineEntryKey(entry);
        isFirst = false;
    }
    return undefined;
}

/**
 * The control-change dividers each entry is preceded by, oldest first, keyed by entry key.
 */
export type ControlDividerPlacements = ReadonlyMap<string, readonly DelegationControlChange[]>;

export const NO_CONTROL_DIVIDERS: ControlDividerPlacements = new Map();

/**
 * Places a divider for every time the Session changed hands (see {@link takeoverDividerPlacement} for one); a change the
 * timeline cannot place is left out.
 */
export function controlDividerPlacements(
    timeline: readonly AgentChatTimelineEntry[],
    changes: readonly DelegationControlChange[],
    isHistoryComplete: boolean,
): ControlDividerPlacements {
    const before = new Map<string, DelegationControlChange[]>();
    for (const change of changes) {
        const entryKey = takeoverDividerPlacement(timeline, change.at, isHistoryComplete);
        if (entryKey === undefined) continue;
        const list = before.get(entryKey) ?? [];
        list.push(change);
        before.set(entryKey, list);
    }
    return before;
}
