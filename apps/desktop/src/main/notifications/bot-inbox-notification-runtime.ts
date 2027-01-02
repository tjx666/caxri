import type { MainRequest } from '@caxri/protocol';
import { isCaxriError } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';

import type { DesktopServerConnection } from '../connection/server-connection';
import type { AgentNotificationDelivery } from './agent-notification-delivery';
import type { BotInboxNotificationCoordinator } from './bot-inbox-notifications';
import { createBotInboxNotificationCoordinator } from './bot-inbox-notifications';

interface DesktopBotInboxNotificationOptions {
    /**
     * The process-wide delivery shared with the other notification families; see `AgentNotificationDelivery`.
     */
    delivery: AgentNotificationDelivery;
    handleMainMethod: (request: MainRequest) => Promise<unknown>;
    isBotShown: () => boolean;
    logger: () => StructuredLogger | undefined;
    supervisor: DesktopServerConnection;
}

/**
 * Binds the Bot Inbox coordinator to Electron. A click goes through the ordinary `caxriBot.open` Main method, so it
 * raises the primary Workbench window and switches its Navigation Rail to Caxri Bot with its Inbox shown.
 */
export function createDesktopBotInboxNotifications({
    delivery,
    handleMainMethod,
    isBotShown,
    logger,
    supervisor,
}: DesktopBotInboxNotificationOptions): BotInboxNotificationCoordinator {
    return createBotInboxNotificationCoordinator({
        isBotFocused: isBotShown,
        loadInbox: async () => (await supervisor.request('bot.inbox.list', {})).items,
        loadSettings: async () => (await supervisor.request('settings.get')).value,
        onDecision: ({ itemCount, outcome }) => {
            logger()?.write('info', logEventCatalog.agentNotifications.decided, {
                fields: { attentionKind: 'botInbox', itemCount, outcome },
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
        openInbox: async () => {
            await handleMainMethod({ method: 'caxriBot.open', params: { target: 'inbox' } });
        },
        showNotification: (notification, onClick) => delivery.show(notification, onClick),
    });
}
