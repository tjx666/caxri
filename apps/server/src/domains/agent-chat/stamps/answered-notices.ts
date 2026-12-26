import type { AgentChatItem, AgentChatPatchOperation } from '@caxri/protocol';

import type { CaxriDatabase } from '../../db';
import { chatStateStore } from '../chat-state-store';

/**
 * Durable storage for the `answered` notices of one Chat, so a history replay after a Server Core restart can put them
 * back (see {@link carryAnsweredNotices}).
 */
export interface AnsweredNoticeStore {
    load(): readonly AnsweredNoticeEntry[];
    save(notice: AgentChatItem, after: string | undefined): void;
    remove(itemIds: readonly string[]): void;
}

/**
 * Binds durable `answered` notice storage for one Chat Terminal's projection.
 */
export function bindProjectionAnsweredNotices(
    database: CaxriDatabase,
    terminalId: string,
): AnsweredNoticeStore {
    return {
        load: () => chatStateStore(database).answeredNotices.list(terminalId),
        save: (notice, after) =>
            chatStateStore(database).answeredNotices.save(terminalId, notice, after),
        remove: (itemIds) => chatStateStore(database).answeredNotices.remove(terminalId, itemIds),
    };
}

/**
 * An `answered` notice with the id of the item it followed, the anchor a replay re-inserts it after.
 */
export interface AnsweredNoticeEntry {
    notice: AgentChatItem;
    after: string | undefined;
}

/**
 * The `answered` notices among `items`, each with the item that precedes it.
 */
export function answeredNoticeEntries(items: readonly AgentChatItem[]): AnsweredNoticeEntry[] {
    return items.flatMap((item, index) =>
        item.type === 'notice' && item.kind === 'answered' && item.turnId !== undefined
            ? [{ notice: item, after: index > 0 ? items[index - 1].id : undefined }]
            : [],
    );
}

/**
 * Keeps each `answered` notice through a history replay. Server Core records the notice itself when the user answers a
 * question (`agentChatAnsweredNotice`); no provider's history carries it, so the `reset` batch that rebuilds a resumed
 * Chat (Retry after a crash, any restart of the provider process, or a Server Core restart) would otherwise drop it and
 * leave the Agent acting on a choice the transcript no longer mentions. A notice stays only while the replay still
 * holds its turn, so a rewind past that turn drops it. It goes back after the item it followed, or after its turn's
 * first item (the user's message) when that item's replayed id differs. Notices are persisted (see
 * {@link AnsweredNoticeStore}); `dropped` lists the ones this replay no longer holds a place for.
 */
export function carryAnsweredNoticeEntries(
    entries: readonly AnsweredNoticeEntry[],
    operations: readonly AgentChatPatchOperation[],
): { operations: readonly AgentChatPatchOperation[]; dropped: string[] } {
    const resetIndex = operations.findIndex((operation) => operation.op === 'reset');
    if (resetIndex === -1 || entries.length === 0) return { operations, dropped: [] };
    const carried = [...operations];
    let isChanged = false;
    const dropped: string[] = [];
    const upsertIndex = (isMatch: (item: AgentChatItem) => boolean): number =>
        carried.findIndex(
            (operation, index) =>
                index > resetIndex && operation.op === 'upsertItem' && isMatch(operation.item),
        );
    for (const { notice, after } of entries) {
        if (upsertIndex((item) => item.id === notice.id) !== -1) continue;
        let index =
            after === undefined
                ? -1
                : upsertIndex((item) => item.id === after && item.turnId === notice.turnId);
        if (index === -1) index = upsertIndex((item) => item.turnId === notice.turnId);
        if (index === -1) {
            dropped.push(notice.id);
            continue;
        }
        carried.splice(index + 1, 0, { op: 'upsertItem', item: notice });
        isChanged = true;
    }
    return { operations: isChanged ? carried : operations, dropped };
}

/**
 * {@link carryAnsweredNoticeEntries} over the notices found in `previous` items.
 */
export function carryAnsweredNotices(
    previous: readonly AgentChatItem[],
    operations: readonly AgentChatPatchOperation[],
): readonly AgentChatPatchOperation[] {
    return carryAnsweredNoticeEntries(answeredNoticeEntries(previous), operations).operations;
}
