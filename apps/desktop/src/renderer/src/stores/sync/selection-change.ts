import type { BootstrapState, ServerEvent } from '@caxri/protocol';

import {
    isSessionCommandConvergenceReason,
    resolveNextSessionCommandConvergence,
} from '../session-command-convergence';
import { pendingOptimisticSessionCreation } from '../workbench/optimistic-session-registry';
import { applySelectionToSnapshot, noteLocalSelectionApplied } from '../workbench-environments';
import { reconcileOptimisticSelectionSnapshot } from './optimistic-selection';

type SelectionStateChangedPayload = Extract<
    Extract<ServerEvent, { event: 'state.changed' }>['payload'],
    { kind: 'selection' }
>;

type StateChangedPayload = Extract<ServerEvent, { event: 'state.changed' }>['payload'];

function applySelectionPreservingPendingCreation(
    base: BootstrapState,
    payload: SelectionStateChangedPayload,
): BootstrapState {
    const applied = applySelectionToSnapshot(base, payload);
    const isMyWindow = base.windowKey !== undefined && payload.windowKey === base.windowKey;
    if (
        isMyWindow &&
        base.selectedSessionId !== undefined &&
        base.selectedSessionId !== payload.sessionId &&
        pendingOptimisticSessionCreation(base.selectedSessionId) !== undefined
    ) {
        return {
            ...applied,
            openSessionIds: base.openSessionIds,
            selectedProjectId: base.selectedProjectId,
            selectedSessionId: base.selectedSessionId,
        };
    }
    return applied;
}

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
    updateBootstrap((current) =>
        reconcileOptimisticSelectionSnapshot(
            current,
            (base) => applySelectionPreservingPendingCreation(base, payload),
            payload.sessionId,
        ),
    );
    noteLocalSelectionApplied(payload);
    return true;
}

interface WorkbenchStateChangeActions {
    readBootstrap: () => BootstrapState | undefined;
    updateBootstrap: (updater: (current: BootstrapState) => BootstrapState) => void;
    refreshWorkbench: () => Promise<void>;
    enqueueRecords: (
        sessionIds: readonly string[],
        terminalIds: readonly string[],
        options?: { joinInFlightUnknownSessions?: boolean },
    ) => Promise<void>;
}

async function applySelectionAfterRecordRead(
    payload: SelectionStateChangedPayload,
    actions: WorkbenchStateChangeActions,
): Promise<void> {
    /**
     * A newly created Session announces `kind: 'records'` right before `kind: 'selection'`. Joining the targeted
     * `app.records` read populates the Session and its `SessionState` without issuing a full `app.bootstrap`; if the
     * Session still lacks `SessionState` afterwards (for example a previously slimmed Session), fall back to
     * `refreshWorkbench`.
     */
    await actions.enqueueRecords([payload.sessionId], [], { joinInFlightUnknownSessions: true });
    if (didApplyLocalSelectionPayload(payload, actions.readBootstrap, actions.updateBootstrap))
        return;
    await actions.refreshWorkbench();
}

/**
 * Applies a `state.changed` Server event using incremental selection or record refreshes when possible, and wires
 * session-command convergence listeners to the resulting refresh promise.
 */
export function handleWorkbenchStateChange(
    payload: StateChangedPayload,
    actions: WorkbenchStateChangeActions,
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
                  : applySelectionAfterRecordRead(payload, actions)
              : actions.enqueueRecords(payload.sessionIds, payload.terminalIds);
    if (payload.kind === 'selection')
        resolveNextSessionCommandConvergence('session.select', refresh);
    else if (payload.kind === 'full' && isSessionCommandConvergenceReason(payload.reason))
        resolveNextSessionCommandConvergence(payload.reason, refresh);
    // Fire-and-forget: refresh callbacks catch their own Server request failures.
    void refresh;
}
