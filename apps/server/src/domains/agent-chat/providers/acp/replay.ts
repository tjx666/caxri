import type {
    AgentChatCommand,
    AgentChatItem,
    AgentChatPatchOperation,
    AgentChatTurn,
} from '@caxri/protocol';
import { MAX_AGENT_CHAT_TEXT_LENGTH } from '@caxri/protocol';

import { clip, closeDanglingItem, MAX_TRACKED_TURNS } from '../../chat-items';
import type { AcpDialect } from './dialect';

/**
 * History a `session/load` replays, folded locally and applied as one reset so a long conversation is not streamed into
 * the projection delta by delta.
 */
export interface AcpReplay {
    items: Map<string, AgentChatItem>;
    turns: AgentChatTurn[];
    /**
     * Replayed `/compact` turns keyed by turn id, storing the timestamp of the opening `/compact` frame.
     */
    compactionTurns: Map<string, number | undefined>;
    commands?: AgentChatCommand[];
}

export function createAcpReplay(): AcpReplay {
    return { items: new Map(), turns: [], compactionTurns: new Map() };
}

/**
 * Folds `operations` into replayed history: upserts replace by id (keeping first-seen order), and deltas append to the
 * item they name.
 */
export function foldAcpReplay(
    replay: AcpReplay,
    operations: readonly AgentChatPatchOperation[],
    eventTime: number | undefined,
): void {
    for (const operation of operations) {
        if (operation.op === 'upsertItem') {
            const { item } = operation;
            const createdAt = replay.items.get(item.id)?.createdAt ?? item.createdAt ?? eventTime;
            replay.items.set(item.id, createdAt === undefined ? item : { ...item, createdAt });
        } else if (operation.op === 'appendText') {
            const item = replay.items.get(operation.itemId);
            if (item?.type === 'agentMessage' || item?.type === 'reasoning')
                replay.items.set(item.id, {
                    ...item,
                    text: clip(item.text + operation.delta, MAX_AGENT_CHAT_TEXT_LENGTH),
                });
        }
    }
}

/**
 * Inserts a provisional `compacted` notice at the end of a replayed `/compact` turn before the next turn opens (or
 * replay finishes), preserving timeline position. `finalizeAcpReplay` removes it if the turn did not complete cleanly.
 */
export function finishReplayedCompactionTurn(replay: AcpReplay): void {
    const last = replay.turns.at(-1);
    if (!last || !replay.compactionTurns.has(last.id)) return;
    const noticeId = `${last.id}:compacted`;
    if (replay.items.has(noticeId)) return;
    let createdAt = replay.compactionTurns.get(last.id);
    for (const item of replay.items.values()) {
        if (item.turnId === last.id && item.createdAt !== undefined)
            createdAt =
                createdAt === undefined ? item.createdAt : Math.max(createdAt, item.createdAt);
    }
    replay.items.set(noticeId, {
        id: noticeId,
        turnId: last.id,
        type: 'notice',
        kind: 'compacted',
        ...(createdAt !== undefined && { createdAt }),
    });
}

/**
 * Settles replayed turn statuses, validates provisional `compacted` notices against the dialect's no-op and in-band
 * error checks, and returns the replacement projection operations along with whether the final turn completed as a
 * compaction.
 */
export function finalizeAcpReplay(
    replay: AcpReplay,
    settledTurns: AgentChatTurn['status'],
    dialect: Pick<AcpDialect, 'inBandTurnError' | 'isNoOpCompaction'>,
): { endedWithCompaction: boolean; operations: AgentChatPatchOperation[] } {
    for (const turn of replay.turns) if (turn.status === 'interrupted') turn.status = settledTurns;
    const completedCompactionTurns = new Set<string>();
    if (replay.compactionTurns.size > 0) {
        const itemsByTurn = new Map<string, AgentChatItem[]>();
        for (const item of replay.items.values()) {
            // Exclude the provisional `compacted` notice so `inBandTurnError` still inspects the real final item.
            if (!item.turnId || item.id === `${item.turnId}:compacted`) continue;
            const list = itemsByTurn.get(item.turnId);
            if (list) list.push(item);
            else itemsByTurn.set(item.turnId, [item]);
        }
        for (const turn of replay.turns) {
            if (!replay.compactionTurns.has(turn.id)) continue;
            const turnItems = itemsByTurn.get(turn.id) ?? [];
            const isCompleted =
                turn.status === 'completed' &&
                !dialect.isNoOpCompaction?.(turnItems) &&
                !dialect.inBandTurnError?.(turnItems);
            if (isCompleted) completedCompactionTurns.add(turn.id);
            else replay.items.delete(`${turn.id}:compacted`);
        }
    }
    const lastTurn = replay.turns.at(-1);
    const isEndedWithCompaction =
        lastTurn !== undefined && completedCompactionTurns.has(lastTurn.id);
    const operations: AgentChatPatchOperation[] = [{ op: 'reset' }];
    for (const item of replay.items.values())
        operations.push({ op: 'upsertItem', item: closeDanglingItem(item) ?? item });
    operations.push({
        op: 'state',
        state: { turns: replay.turns.slice(-MAX_TRACKED_TURNS), activeTurnId: null },
    });
    return { endedWithCompaction: isEndedWithCompaction, operations };
}
