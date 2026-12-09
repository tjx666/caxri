import type { ServerEvent } from '@caxri/protocol';
import { isCaxriError } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';
import { BrowserWindow } from 'electron';

import type { DesktopServerConnection } from '../connection/server-connection';
import { activateSession } from '../external-activation/session-activation';
import type { AgentNotificationDelivery } from './agent-notification-delivery';
import type { AgentNotificationCoordinator } from './agent-notifications';
import { createAgentNotificationCoordinator } from './agent-notifications';

interface DesktopAgentNotificationOptions {
    /**
     * The process-wide delivery shared with delivery-failure alerts; see `AgentNotificationDelivery`.
     */
    delivery: AgentNotificationDelivery;
    focusMainWindow: (windowKey?: string) => Promise<BrowserWindow>;
    /**
     * Whether some window is showing the Session to the user right now; see `WindowPresenceRegistry.isSessionShown`.
     */
    isSessionShown: (sessionId: string) => boolean;
    logger: () => StructuredLogger | undefined;
    supervisor: DesktopServerConnection;
    sendEvent: (event: ServerEvent) => void;
}

/**
 * True while any Caxri window (a workbench window or Caxri Bot) is the focused, visible, unminimized app window.
 */
function isCaxriWindowFocused(): boolean {
    const window = BrowserWindow.getFocusedWindow();
    return window !== null && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
}

/**
 * Binds the pure attention coordinator to Electron and the exact Desktop Server lease. A click revalidates the Session
 * before changing durable selection, so stale system notifications cannot navigate to an archived or deleted Session.
 */
export function createDesktopAgentNotifications({
    delivery,
    focusMainWindow,
    isSessionShown,
    logger,
    supervisor,
    sendEvent,
}: DesktopAgentNotificationOptions): AgentNotificationCoordinator {
    return createAgentNotificationCoordinator({
        activateSession: async (sessionId) => {
            await activateSession({ focusMainWindow, supervisor }, sessionId);
        },
        isAppFocused: isCaxriWindowFocused,
        isSessionVisible: isSessionShown,
        loadBootstrap: () => supervisor.request('app.bootstrap'),
        loadRecords: (parameters) => supervisor.request('app.records', parameters),
        loadReplySummary: async (sessionId) =>
            (await supervisor.request('agent.replySummary', { sessionId })).summary,
        loadSettings: async () => (await supervisor.request('settings.get')).value,
        onDecision: (decision) => {
            if (
                decision.outcome === 'shown' &&
                (decision.attentionKind === 'waiting' || decision.attentionKind === 'completed')
            ) {
                sendEvent({
                    event: 'agent.notification',
                    payload: {
                        sessionId: decision.sessionId,
                        attentionKind: decision.attentionKind,
                    },
                });
            }
            logger()?.write('info', logEventCatalog.agentNotifications.decided, {
                fields: {
                    attentionGeneration: decision.attentionGeneration,
                    attentionKind: decision.attentionKind ?? null,
                    durationMs: decision.durationMs ?? null,
                    outcome: decision.outcome,
                    replySummary: decision.replySummary ?? null,
                    sessionId: decision.sessionId,
                },
            });
        },
        onNotificationsSuppressed: (count) => {
            logger()?.write('info', logEventCatalog.agentNotifications.settingsRefreshSuppressed, {
                fields: { suppressedCount: count },
            });
        },
        onError: (error) => {
            const errorKind = isCaxriError(error)
                ? error.code
                : error instanceof Error
                  ? error.name
                  : typeof error;
            logger()?.write('warn', logEventCatalog.agentNotifications.operationFailed, {
                fields: { errorKind },
            });
        },
        showNotification: (notification, onClick) => delivery.show(notification, onClick),
    });
}
