import type { BootstrapState } from '@caxri/protocol';
import { assertNever } from '@caxri/protocol';

import { gpuIncidentBudget } from '../../features/gpu/gpu-incident-budget';
import { gpuRecoveryNotificationCoordinator } from '../../features/gpu/gpu-recovery-notifications';
import { translate } from '../../i18n';
import { caxri } from '../../lib/caxri';
import { showConfigChangeError } from '../config-error-notice';
import { pushToast } from '../toasts';
import {
    createEnvironmentEventHandler,
    isNoticeEvent,
    reportNoticeEvent,
    watchEnvironmentConnections,
} from '../workbench-environment-events';
import type { WorkbenchEventHandlers } from '../workbench-event-handlers';
import { isWorkbenchIgnoredEvent } from '../workbench-ignored-events';
import { handleWorkbenchStateChange } from './selection-change';

interface WorkbenchEventSubscriberDependencies {
    applyComposed: (next: BootstrapState) => void;
    bumpAttachEpoch: () => void;
    enqueueRecords: (
        sessionIds: readonly string[],
        terminalIds: readonly string[],
        options?: { joinInFlightUnknownSessions?: boolean },
    ) => Promise<void>;
    readBootstrap: () => BootstrapState | undefined;
    refreshWorkbench: () => Promise<void>;
    setFullScreen: (isFullScreen: boolean) => void;
    setRuntimeStatus: (runtime: BootstrapState['runtime']) => void;
    updateBootstrap: (updater: (current: BootstrapState) => BootstrapState) => void;
}

/**
 * Builds the environment-connection watcher and the single `caxri.onEvent` Runtime event subscription for the Workbench
 * store. Unhandled events remain explicit so adding a new Server event fails compilation instead of being dropped.
 */
export function createWorkbenchEventSubscribers(
    dependencies: WorkbenchEventSubscriberDependencies,
): {
    subscribeWorkbenchEnvironments: () => () => void;
    subscribeWorkbenchEvents: (handlers: WorkbenchEventHandlers) => () => void;
} {
    const applyEnvironmentEvent = createEnvironmentEventHandler({
        applyComposed: dependencies.applyComposed,
        bootstrap: dependencies.readBootstrap,
        refresh: dependencies.refreshWorkbench,
    });

    const subscribeWorkbenchEnvironments = (): (() => void) =>
        watchEnvironmentConnections({
            bumpAttachEpoch: dependencies.bumpAttachEpoch,
            refresh: dependencies.refreshWorkbench,
        });

    const subscribeWorkbenchEvents = (handlers: WorkbenchEventHandlers): (() => void) =>
        caxri.onEvent((event, environmentId) => {
            if (isWorkbenchIgnoredEvent(event)) return;
            if (environmentId !== undefined) {
                applyEnvironmentEvent(event, environmentId);
                return;
            }
            if (isNoticeEvent(event)) {
                reportNoticeEvent(event, dependencies.readBootstrap());
                return;
            }
            switch (event.event) {
                case 'state.changed': {
                    handleWorkbenchStateChange(event.payload, {
                        readBootstrap: dependencies.readBootstrap,
                        updateBootstrap: dependencies.updateBootstrap,
                        refreshWorkbench: dependencies.refreshWorkbench,
                        enqueueRecords: dependencies.enqueueRecords,
                    });
                    return;
                }
                case 'runtime.status': {
                    const payload = event.payload;
                    if (payload.status === 'ready') {
                        dependencies.bumpAttachEpoch();
                        /**
                         * Runtime readiness alone does not mean restored PTYs accept input yet. Keep the visible status
                         * non-ready until one bootstrap snapshot replaces stale pre-restart Terminal records; otherwise
                         * a pane can still look running and silently discard keystrokes before its replacement PTY
                         * exists.
                         */
                        // Fire-and-forget: refreshWorkbench() catches its own Server request failures.
                        void dependencies.refreshWorkbench();
                        return;
                    }
                    dependencies.setRuntimeStatus(payload);
                    return;
                }
                case 'host.connectionChanged': {
                    if (event.payload.status === 'replaced') {
                        pushToast('error', translate('core.workbench.profileTakenOver'));
                        return;
                    }
                    /**
                     * PTY output sent while the Desktop↔Server socket was down (observed on macOS sleep/wake) was
                     * dropped without replay: without a forced re-attach every backgrounded Terminal pane would stay
                     * frozen at the last byte received before the outage. Refresh converged state too: durable recovery
                     * may have been reset when a replacement Server took over.
                     */
                    dependencies.bumpAttachEpoch();
                    // Fire-and-forget: refreshWorkbench() catches its own Server request failures.
                    void dependencies.refreshWorkbench();
                    return;
                }
                case 'settings.changed':
                case 'keybindings.changed':
                case 'theme.changed':
                    if (event.payload.error) showConfigChangeError(event.payload.error);
                    // Fire-and-forget: refreshWorkbench() catches its own Server request failures.
                    else void dependencies.refreshWorkbench();
                    return;
                case 'command.execute':
                    handlers.onCommand(
                        event.payload.command,
                        event.payload.viaAccelerator === true,
                    );
                    return;
                case 'desktop.openRequested':
                    handlers.onDesktopOpen(event.payload);
                    return;
                case 'settings.openRequested':
                    handlers.onSettingsTarget(event.payload.target);
                    return;
                case 'window.fullScreen':
                    if (event.payload.window === 'workbench')
                        dependencies.setFullScreen(event.payload.isFullScreen);
                    return;
                case 'gpu.recoveryRequested':
                    gpuIncidentBudget.recordIncident(event.payload.correlationId);
                    gpuRecoveryNotificationCoordinator.notifyGpuProcessRecovery(
                        event.payload.correlationId,
                    );
                    return;
                default:
                    return assertNever(event, 'Unhandled workbench Runtime event');
            }
        });

    return {
        subscribeWorkbenchEnvironments,
        subscribeWorkbenchEvents,
    };
}
