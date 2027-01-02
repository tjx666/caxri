import type { CommandId, ServerEvent } from '@caxri/protocol';

import type { DesktopServerConnection } from './connection/server-connection';
import type { MainMethodHandlerOptions } from './main-methods';
import { PRIMARY_WINDOW_KEY } from './window-presence-registry';

/**
 * Runs a command in the Workbench Renderer, which owns every command-backed menu item.
 */
export function workbenchCommandDispatcher(
    sendEvent: (event: ServerEvent) => void,
): (command: CommandId, isViaAccelerator: boolean) => void {
    return (command, isViaAccelerator) =>
        sendEvent({
            event: 'command.execute',
            payload: { command, viaAccelerator: isViaAccelerator },
        });
}

/**
 * Routes Caxri Bot open and stop controls from Main (native notifications, menu bar, or CLI/E2E) to the primary
 * Workbench window and the local Server.
 */
export function createWorkbenchHandOffs(options: {
    /**
     * Raises a Workbench window: the primary window by default.
     */
    focusMainWindow: (windowKey?: string) => Promise<unknown>;
    sendEvent: (event: ServerEvent, windowKey?: string) => void;
    supervisor: () => DesktopServerConnection;
}): Pick<MainMethodHandlerOptions, 'openCaxriBotInWorkbench' | 'stopCaxriBot'> {
    return {
        openCaxriBotInWorkbench: async (target) => {
            // Wait for the primary Workbench Renderer so a reopened window is already listening for the navigation event.
            await options.focusMainWindow(PRIMARY_WINDOW_KEY);
            options.sendEvent(
                { event: 'caxriBot.openRequested', payload: target ? { target } : {} },
                PRIMARY_WINDOW_KEY,
            );
        },
        stopCaxriBot: async () => {
            await options.supervisor().request('bot.stop');
        },
    };
}
