import type { SessionState } from '@caxri/protocol';
import { listPanes, listPaneTabs } from '@caxri/protocol';

const pendingOptimisticSessions = new Map<string, Promise<boolean>>();
const pendingOptimisticTerminals = new Map<string, Promise<boolean>>();

/**
 * Registers an in-flight optimistic Chat Session and Terminal UUID pair, returning the completion callback called once
 * `session.create` either settles or rolls back.
 */
export function registerOptimisticCreation(
    sessionId: string,
    terminalId: string,
): (didSucceed: boolean) => void {
    const completion = Promise.withResolvers<boolean>();
    pendingOptimisticSessions.set(sessionId, completion.promise);
    pendingOptimisticTerminals.set(terminalId, completion.promise);
    let isSettled = false;
    return (didSucceed: boolean) => {
        if (isSettled) return;
        isSettled = true;
        pendingOptimisticSessions.delete(sessionId);
        pendingOptimisticTerminals.delete(terminalId);
        completion.resolve(didSucceed);
    };
}

/**
 * Returns the in-flight creation promise when `sessionId` was mounted optimistically and `session.create` has not yet
 * settled on Server Core, or `undefined` once durable. Returning `undefined` synchronously keeps ordinary settled paths
 * free of extra microtask hops.
 */
export function pendingOptimisticSessionCreation(sessionId: string): Promise<boolean> | undefined {
    return pendingOptimisticSessions.get(sessionId);
}

/**
 * Returns the in-flight creation promise when `terminalId` belongs to an optimistic Chat Session whose `session.create`
 * IPC is still in flight, or `undefined` once durable.
 */
export function pendingOptimisticTerminalCreation(
    terminalId: string,
): Promise<boolean> | undefined {
    return pendingOptimisticTerminals.get(terminalId);
}

/**
 * Preserves the existing `paneLayout` UUIDs when both states represent an unsplit single-pane layout holding the exact
 * same single Terminal tab in the same Workbench Root. Optimistic creation mounts `<AgentChatPane>` with client-minted
 * pane/tab IDs before `session.create` persists Server-minted pane/tab IDs, so keeping the equivalent single-tab layout
 * prevents tab-bar or accessibility ID churn across both the RPC settle and later `app.records` refreshes.
 */
export function preserveSingleTerminalPaneLayout(
    existing: SessionState | undefined,
    incoming: SessionState,
): SessionState {
    if (!existing || existing.workbenchRootProjectId !== incoming.workbenchRootProjectId)
        return incoming;
    if (listPanes(existing.paneLayout).length !== 1 || listPanes(incoming.paneLayout).length !== 1)
        return incoming;
    const existingTabs = listPaneTabs(existing.paneLayout);
    const incomingTabs = listPaneTabs(incoming.paneLayout);
    const shouldPreservePaneIds =
        existingTabs.length === 1 &&
        incomingTabs.length === 1 &&
        existingTabs[0]?.tab.resource.kind === 'terminal' &&
        incomingTabs[0]?.tab.resource.kind === 'terminal' &&
        existingTabs[0].tab.resource.terminalId === incomingTabs[0].tab.resource.terminalId;
    return shouldPreservePaneIds ? { ...incoming, paneLayout: existing.paneLayout } : incoming;
}
