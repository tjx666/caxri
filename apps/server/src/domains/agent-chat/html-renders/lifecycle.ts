import type { AgentChatSnapshot, AgentChatTurn } from '@caxri/protocol';
import { extractHtmlRenderIdsFromText } from '@caxri/protocol';

import type { CaxriDatabase } from '../../db';
import { htmlRenderConversationKey } from '../../db';
import { chatStateStore } from '../chat-state-store';
import type { HtmlRenderBlobStore } from './store';

export interface ForkHtmlRenderCut {
    excludedRenderIds: Set<string>;
    excludedTurnIdHints: Set<string>;
    isEmptyFork: boolean;
}

/**
 * Computes which mounts belong after a fork cut so only pre-cut cards are copied to the forked Chat.
 */
export function computeForkHtmlRenderCut(
    snapshot: Pick<AgentChatSnapshot, 'items' | 'turns' | 'truncated'>,
    keptTurns: number,
    isWholeConversation: boolean,
): ForkHtmlRenderCut {
    if (isWholeConversation) {
        return { excludedRenderIds: new Set(), excludedTurnIdHints: new Set(), isEmptyFork: false };
    }
    if (keptTurns === 0 && !snapshot.truncated) {
        return { excludedRenderIds: new Set(), excludedTurnIdHints: new Set(), isEmptyFork: true };
    }
    const removedTurns = snapshot.turns.slice(keptTurns);
    return collectTurnsHtmlRenderTargets(removedTurns, snapshot.items);
}

function collectTurnsHtmlRenderTargets(
    turns: readonly AgentChatTurn[],
    items: ReadonlyArray<AgentChatSnapshot['items'][number]>,
): ForkHtmlRenderCut {
    const excludedTurnIdHints = new Set(turns.map((turn) => turn.id));
    const excludedRenderIds = new Set<string>();
    for (const turn of turns) {
        const htmlRenders = turn.htmlRenders ?? [];
        for (const reference of htmlRenders) excludedRenderIds.add(reference.renderId);
    }
    for (const item of items) {
        if (item.type !== 'command' || !item.turnId || !excludedTurnIdHints.has(item.turnId))
            continue;
        for (const renderId of extractHtmlRenderIdsFromText(item.output)) {
            excludedRenderIds.add(renderId);
        }
    }
    return { excludedRenderIds, excludedTurnIdHints, isEmptyFork: false };
}

/**
 * Copies authorized pre-cut HTML render mounts from the source Chat to the newly created forked Chat before it starts.
 */
export function copyHtmlRendersForFork(
    database: CaxriDatabase,
    sourceTerminalId: string,
    targetTerminalId: string,
    targetAgentSessionId: string | undefined,
    cut: ForkHtmlRenderCut,
): number {
    if (cut.isEmptyFork) return 0;
    const sourceTerminal = database.getTerminal(sourceTerminalId);
    if (!sourceTerminal) return 0;
    const sourceKey = htmlRenderConversationKey(sourceTerminalId, sourceTerminal.agentSessionId);
    const targetKey = htmlRenderConversationKey(targetTerminalId, targetAgentSessionId);
    return chatStateStore(database).htmlRenders.copyMounts({
        sourceTerminalId,
        sourceConversationKey: sourceKey,
        targetTerminalId,
        targetConversationKey: targetKey,
        excludedRenderIds: cut.excludedRenderIds,
        excludedTurnIdHints: cut.excludedTurnIdHints,
    });
}

export function linkHtmlRendersForRewindVersion(
    database: CaxriDatabase,
    terminalId: string,
    versionId: string,
    removedTurns: readonly AgentChatTurn[],
    items: ReadonlyArray<AgentChatSnapshot['items'][number]>,
): string[] {
    const terminal = database.getTerminal(terminalId);
    const conversationKey = htmlRenderConversationKey(terminalId, terminal?.agentSessionId);
    const targets = collectTurnsHtmlRenderTargets(removedTurns, items);
    return chatStateStore(database).htmlRenders.linkToVersion({
        terminalId,
        conversationKey,
        versionId,
        renderIds: targets.excludedRenderIds,
        turnIdHints: targets.excludedTurnIdHints,
    });
}

export function commitHtmlRendersRewind(
    database: CaxriDatabase,
    terminalId: string,
    agentSessionId: string | null,
    renderIds: readonly string[],
): void {
    if (renderIds.length === 0) return;
    const conversationKey = htmlRenderConversationKey(terminalId, agentSessionId);
    chatStateStore(database).htmlRenders.removeMounts(terminalId, conversationKey, renderIds);
}

export function rebindHtmlRenderConversation(
    database: CaxriDatabase,
    terminalId: string,
    fromAgentSessionId: string | null | undefined,
    toAgentSessionId: string | null | undefined,
): void {
    if (!toAgentSessionId || fromAgentSessionId === toAgentSessionId) return;
    const fromKey = htmlRenderConversationKey(terminalId, fromAgentSessionId);
    chatStateStore(database).htmlRenders.rebindConversationKey(
        terminalId,
        fromKey,
        toAgentSessionId,
    );
}

/**
 * Deletes unreferenced blob rows and sweeps orphan `.html` / stale `.tmp` files from disk.
 */
export function runHtmlRenderGarbageCollection(
    database: CaxriDatabase,
    store: HtmlRenderBlobStore,
): { removedRows: number; removedFiles: number } {
    const model = chatStateStore(database).htmlRenders;
    const removedIds = model.deleteUnreferencedBlobs();
    for (const renderId of removedIds) {
        store.deleteBlob(renderId);
    }
    const known = new Set(model.listBlobIds());
    const removedFiles = store.gcOrphanFiles(known);
    return { removedRows: removedIds.length, removedFiles };
}
