import type { BootstrapState, ServerEvent } from '@caxri/protocol';

import {
    isSessionCommandConvergenceReason,
    resolveNextSessionCommandConvergence,
} from '../session-command-convergence';
import { applySelectionToSnapshot, noteLocalSelectionApplied } from '../workbench-environments';

type SelectionStateChangedPayload = Extract<
    Extract<ServerEvent, { event: 'state.changed' }>['payload'],
    { kind: 'selection' }
>;

type StateChangedPayload = Extract<ServerEvent, { event: 'state.changed' }>['payload'];

/**
 * Applies an incremental `state.changed` (`kind: 'selection'`) event directly onto the current Workbench bootstrap
 * snapshot. Returns `false` when the Session or its `sessionState` is missing and the caller must run a full refresh.
 */
function didApplyLocalSelectionPayload(
    payload: SelectionStateChangedPayload,
    readBootstrap: () => BootstrapState | undefined,
    updateBootstrap: (updater: (current: BootstrapState) => BootstrapState) => void,
): boolean {
    const bootstrap = readBootstrap();
    if (!bootstrap) return false;
    if (bootstrap.sessions.every((session) => session.id !== payload.sessionId)) return false;
    const isMyWindow =
        bootstrap.windowKey !== undefined && payload.windowKey === bootstrap.windowKey;
    // A previously slimmed retired/hidden Session has no `sessionState` in bootstrap; fetch the full snapshot once.
    if (
        isMyWindow &&
        bootstrap.sessionStates.every((state) => state.sessionId !== payload.sessionId)
    )
        return false;
    updateBootstrap((current) => applySelectionToSnapshot(current, payload));
    noteLocalSelectionApplied(payload);
    return true;
}

/**
 * Applies a `state.changed` Server event using incremental selection or record refreshes when possible, and wires
 * session-command convergence listeners to the resulting refresh promise.
 */
export function handleWorkbenchStateChange(
    payload: StateChangedPayload,
    actions: {
        readBootstrap: () => BootstrapState | undefined;
        updateBootstrap: (updater: (current: BootstrapState) => BootstrapState) => void;
        refreshWorkbench: () => Promise<void>;
        enqueueRecords: (
            sessionIds: readonly string[],
            terminalIds: readonly string[],
        ) => Promise<void>;
    },
): void {
    const refresh =
        payload.kind === 'full'
            ? actions.refreshWorkbench()
            : payload.kind === 'selection'
              ? didApplyLocalSelectionPayload(
                    payload,
                    actions.readBootstrap,
                    actions.updateBootstrap,
                )
                  ? Promise.resolve()
                  : actions.refreshWorkbench()
              : actions.enqueueRecords(payload.sessionIds, payload.terminalIds);
    if (payload.kind === 'selection')
        resolveNextSessionCommandConvergence('session.select', refresh);
    else if (payload.kind === 'full' && isSessionCommandConvergenceReason(payload.reason))
        resolveNextSessionCommandConvergence(payload.reason, refresh);
    // Fire-and-forget: refresh callbacks catch their own Server request failures.
    void refresh;
}
