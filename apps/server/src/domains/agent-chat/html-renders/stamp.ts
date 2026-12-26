import type {
    AgentChatHtmlRenderReference,
    AgentChatItem,
    AgentChatPatchOperation,
    AgentChatTurn,
} from '@caxri/protocol';
import { extractHtmlRenderIdsFromText, MAX_HTML_RENDERS_PER_TURN } from '@caxri/protocol';

import type { CaxriDatabase, HtmlRenderMountRow } from '../../db';
import { htmlRenderConversationKey } from '../../db';
import { chatStateStore } from '../chat-state-store';

/**
 * Binds live HTML card mount lookups for one Chat projection to its active conversation branch.
 */
export function bindProjectionHtmlRenders(
    database: CaxriDatabase,
    terminalId: string,
): () => readonly HtmlRenderMountRow[] {
    return () => {
        const agentSessionId = database.getTerminal(terminalId)?.agentSessionId;
        return chatStateStore(database).htmlRenders.listMounts(
            terminalId,
            htmlRenderConversationKey(terminalId, agentSessionId),
        );
    };
}

function toReference(row: HtmlRenderMountRow): AgentChatHtmlRenderReference {
    return {
        renderId: row.renderId,
        title: row.title,
        ...(row.height !== null && { height: row.height }),
    };
}

/**
 * Matches authorized branch mounts to turns without relying solely on unstable provider turn IDs:
 *
 * 1. Scans each turn's command outputs for canonical `htmlr-[0-9a-f]{24}` IDs and attaches matching authorized mounts.
 * 2. Falls back to `turnIdHint` only for authorized mounts not yet matched by command output. Unmatched mounts remain
 *    persisted in SQLite and are never deleted during an incomplete replay. Returns the original `turns` array
 *    reference when nothing changes.
 */
export function stampHtmlRendersOnTurns(
    turns: AgentChatTurn[],
    items: readonly AgentChatItem[],
    mounts: readonly HtmlRenderMountRow[],
): AgentChatTurn[] {
    if (turns.length === 0 || mounts.length === 0) return turns;
    const byId = new Map(mounts.map((mount) => [mount.renderId, mount]));
    const turnIds = new Set(turns.map((turn) => turn.id));
    const perTurn = new Map<string, HtmlRenderMountRow[]>();
    const claimed = new Set<string>();

    const attach = (turnId: string, mount: HtmlRenderMountRow): void => {
        if (claimed.has(mount.renderId)) return;
        const list = perTurn.get(turnId);
        if (list) {
            if (list.length >= MAX_HTML_RENDERS_PER_TURN) return;
            list.push(mount);
        } else {
            perTurn.set(turnId, [mount]);
        }
        claimed.add(mount.renderId);
    };

    for (const item of items) {
        if (item.type !== 'command' || !item.turnId || !turnIds.has(item.turnId)) continue;
        for (const renderId of extractHtmlRenderIdsFromText(item.output)) {
            const mount = byId.get(renderId);
            if (mount) attach(item.turnId, mount);
        }
    }

    for (const mount of mounts) {
        if (claimed.has(mount.renderId)) continue;
        if (mount.turnIdHint && turnIds.has(mount.turnIdHint)) {
            attach(mount.turnIdHint, mount);
        }
    }

    const stamped = turns.map((turn) => {
        const matched = perTurn.get(turn.id);
        if (!matched || matched.length === 0) return turn;
        const references = matched
            .toSorted(
                (left, right) => left.sequence - right.sequence || left.createdAt - right.createdAt,
            )
            .map((mount) => toReference(mount));
        const existing = turn.htmlRenders;
        if (
            existing &&
            existing.length === references.length &&
            existing.every(
                (entry, index) =>
                    entry.renderId === references[index].renderId &&
                    entry.title === references[index].title &&
                    entry.height === references[index].height,
            )
        ) {
            return turn;
        }
        return { ...turn, htmlRenders: references };
    });

    return stamped.some((turn, index) => turn !== turns[index]) ? stamped : turns;
}

/**
 * Stamps authorized HTML render refs onto any `state.turns` operation inside a projection batch.
 */
export function stampHtmlRendersOnOperations(
    operations: readonly AgentChatPatchOperation[],
    currentItems: readonly AgentChatItem[],
    mounts: readonly HtmlRenderMountRow[],
): readonly AgentChatPatchOperation[] {
    if (mounts.length === 0) return operations;
    const hasTurns = operations.some(
        (operation) => operation.op === 'state' && operation.state.turns !== undefined,
    );
    if (!hasTurns) return operations;

    const itemsById = new Map<string, AgentChatItem>();
    const hasReset = operations.some((operation) => operation.op === 'reset');
    if (!hasReset) {
        for (const item of currentItems) itemsById.set(item.id, item);
    }
    for (const operation of operations) {
        if (operation.op === 'upsertItem') {
            itemsById.set(operation.item.id, operation.item);
        } else if (operation.op === 'appendText') {
            const existing = itemsById.get(operation.itemId);
            if (existing?.type === 'command') {
                itemsById.set(existing.id, {
                    ...existing,
                    output: `${existing.output}${operation.delta}`,
                });
            }
        }
    }
    const items = itemsById.values().toArray();

    return operations.map((operation) => {
        if (operation.op !== 'state' || !operation.state.turns) return operation;
        const turns = stampHtmlRendersOnTurns(operation.state.turns, items, mounts);
        return turns === operation.state.turns
            ? operation
            : { op: 'state', state: { ...operation.state, turns } };
    });
}
