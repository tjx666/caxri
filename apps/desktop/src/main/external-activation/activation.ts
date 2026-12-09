import type { ServerEvent } from '@caxri/protocol';
import { logEventCatalog } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { errorLogFields } from '@caxri/system';
import type { App, BrowserWindow } from 'electron';

import type { DesktopServerConnection } from '../connection/server-connection';
import { installSecondInstanceFocus } from '../desktop-profile';
import { openCaxriLink } from './caxri-links';
import { consumeOpenFileRequests, consumeOpenUrlRequests } from './macos-open-requests';
import { installShareInbox } from './share-inbox';

export interface ExternalActivationOptions {
    app: App;
    focusMainWindow: (windowKey?: string) => Promise<BrowserWindow>;
    logger: () => StructuredLogger | undefined;
    profileId: string;
    sendEvent: (event: ServerEvent) => void;
}

/**
 * Requests from outside Caxri to bring its Workbench forward: a second launch of the same profile, a document macOS
 * asks Caxri to open, which is how the bundled share extension hands over what the Share menu gave it
 * (`share-inbox.ts`), and a clicked `caxri://` link (`caxri-links.ts`). All are held until `ready()`, once the primary
 * window's Renderer can receive them.
 */
export function installExternalActivation(options: ExternalActivationOptions): {
    /**
     * Called once the Workbench can receive requests, with the Server connection a `caxri://` link selects through.
     */
    ready(supervisor: Pick<DesktopServerConnection, 'request'>): void;
} {
    const { app, focusMainWindow, logger } = options;
    const secondInstanceFocus = installSecondInstanceFocus(
        app,
        async () => {
            await focusMainWindow();
            logger()?.write('info', logEventCatalog.app.secondInstanceFocused, {
                fields: { profileId: options.profileId },
            });
        },
        (error) =>
            logger()?.write('error', logEventCatalog.app.secondInstanceFocusFailed, {
                fields: errorLogFields(error),
            }),
    );
    let isReady = false;
    return {
        ready: (supervisor) => {
            secondInstanceFocus.ready();
            const readyLogger = logger();
            if (isReady || !readyLogger) return;
            isReady = true;
            installShareInbox({
                homeDirectory: app.getPath('home'),
                isPackaged: app.isPackaged,
                logger: readyLogger,
                onOpenFile: consumeOpenFileRequests,
                deliver: async (payload) => {
                    await focusMainWindow();
                    options.sendEvent({ event: 'desktop.shareReceived', payload });
                },
            });
            consumeOpenUrlRequests((url) => {
                // `openCaxriLink` catches and logs its own failures; the Electron listener cannot await it.
                void openCaxriLink(
                    {
                        focusMainWindow,
                        logger: readyLogger,
                        sendEvent: options.sendEvent,
                        supervisor,
                    },
                    url,
                );
            });
        },
    };
}
