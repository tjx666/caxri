import type { PaneLayout, TerminalSurface } from '@caxri/protocol';
import { isChatTerminal, listPaneTerminalIds } from '@caxri/protocol';

export interface WorkbenchRetentionBootstrap {
    readonly sessions: ReadonlyArray<{ readonly id: string }>;
    readonly sessionStates: ReadonlyArray<{
        readonly sessionId: string;
        readonly paneLayout: PaneLayout;
    }>;
    readonly terminals: ReadonlyArray<{ readonly id: string; readonly surface?: TerminalSurface }>;
    readonly archivedTerminals: ReadonlyArray<{
        readonly id: string;
        readonly surface?: TerminalSurface;
    }>;
}

type BootstrapSlice = WorkbenchRetentionBootstrap | undefined;

interface WorkbenchRetentionCallbacks {
    pruneKeepAliveSessions: (liveSessionIds: Set<string>) => void;
    retainAgentChatComposerState: (chatTerminalIds: Set<string>) => void;
    retainTerminalProgress: (retainedTerminalIds: Set<string>) => void;
}

/**
 * Tracks previous snapshot array references so retention pruning only walks `sessions`, `sessionStates`, or `terminals`
 * when that exact slice changed identity, replacing O(N) NUL-joined selector strings on every store write.
 */
export function createWorkbenchRetentionSync(callbacks: WorkbenchRetentionCallbacks) {
    let hasRun = false;
    let previousSessions: NonNullable<BootstrapSlice>['sessions'] | undefined;
    let previousSessionStates: NonNullable<BootstrapSlice>['sessionStates'] | undefined;
    let previousRetainedIds: ReadonlySet<string> | undefined;
    let previousTerminals: NonNullable<BootstrapSlice>['terminals'] | undefined;
    let previousArchivedTerminals: NonNullable<BootstrapSlice>['archivedTerminals'] | undefined;

    return (bootstrap: BootstrapSlice, retainedIds: ReadonlySet<string>): void => {
        const sessions = bootstrap?.sessions;
        if (!hasRun || sessions !== previousSessions) {
            previousSessions = sessions;
            callbacks.pruneKeepAliveSessions(new Set(sessions ? sessions.map(({ id }) => id) : []));
        }

        const sessionStates = bootstrap?.sessionStates;
        if (
            !hasRun ||
            sessionStates !== previousSessionStates ||
            retainedIds !== previousRetainedIds
        ) {
            previousSessionStates = sessionStates;
            previousRetainedIds = retainedIds;
            const liveTerminalIds = new Set<string>();
            if (sessionStates) {
                for (const state of sessionStates) {
                    if (!retainedIds.has(state.sessionId)) continue;
                    for (const id of listPaneTerminalIds(state.paneLayout)) liveTerminalIds.add(id);
                }
            }
            callbacks.retainTerminalProgress(liveTerminalIds);
        }

        if (
            bootstrap &&
            (bootstrap.terminals !== previousTerminals ||
                bootstrap.archivedTerminals !== previousArchivedTerminals)
        ) {
            previousTerminals = bootstrap.terminals;
            previousArchivedTerminals = bootstrap.archivedTerminals;
            const chatIds = new Set<string>();
            for (const terminal of bootstrap.terminals)
                if (isChatTerminal(terminal)) chatIds.add(terminal.id);
            for (const terminal of bootstrap.archivedTerminals)
                if (isChatTerminal(terminal)) chatIds.add(terminal.id);
            callbacks.retainAgentChatComposerState(chatIds);
        }

        hasRun = true;
    };
}
