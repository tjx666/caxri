import { HTML_PREVIEW_SCHEME } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';
import type { BrowserWindow } from 'electron';

import { isBenignRendererErrorMessage } from '../shared/renderer-error-policy';
import { consoleErrorLogFields } from './console-error-fields';
import { evictChatRendersForWindow } from './html-preview/chat-render-store';
import { observeRendererCrashes } from './renderer-crash-recovery';
import { observeRendererHangs } from './renderer-hang-observer';

const CHAT_RENDER_URL_PREFIX = `${HTML_PREVIEW_SCHEME}://render-`;

function stripHash(url: string): string {
    const index = url.indexOf('#');
    return index === -1 ? url : url.slice(0, index);
}

/**
 * Locks inline Agent Chat HTML card frames to their registered snapshot URL and evicts renders owned by the window when
 * it closes. Hash-only updates stay allowed so the bootstrap can read `#caxri-theme=...`, while initial `about:blank`
 * loads, file preview tabs (`caxri-html://<24hex>/...`), and Vite HMR remain untouched.
 */
export function installChatRenderWindowGuards(window: BrowserWindow): void {
    window.webContents.on('will-frame-navigate', (details) => {
        const frameUrl = details.frame?.url ?? '';
        if (!frameUrl.startsWith(CHAT_RENDER_URL_PREFIX)) return;
        if (stripHash(details.url) !== stripHash(frameUrl)) details.preventDefault();
    });
    // Capture `window.id` before destruction; Electron throws if read inside `closed`.
    const windowId = window.id;
    window.on('closed', () => evictChatRendersForWindow(windowId));
}

/**
 * Locks a Workbench Renderer to its own page and mirrors its console errors, preload failures, and hangs into Main's
 * log.
 */
function installRendererGuards(
    window: BrowserWindow,
    options: { logger: () => StructuredLogger | undefined },
): void {
    /**
     * Passive page content never inherits authority from an explicitly trusted Terminal link.
     */
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
        if (url !== window.webContents.getURL()) event.preventDefault();
    });
    installChatRenderWindowGuards(window);
    /**
     * Renderer console errors are otherwise invisible in logs; mirror them so triage can see UI faults.
     */
    window.webContents.on('console-message', (details) => {
        if (details.level !== 'error' || isBenignRendererErrorMessage(details.message)) return;
        options.logger()?.write('error', logEventCatalog.renderer.consoleError, {
            fields: consoleErrorLogFields(details),
        });
    });
    window.webContents.on('preload-error', () => {
        options.logger()?.write('error', logEventCatalog.renderer.preloadError, {
            fields: { code: 'PRELOAD_ERROR' },
        });
    });
    observeRendererHangs(window.webContents, logEventCatalog.window, options.logger);
}

/**
 * A Workbench window's guards plus crash recovery, which may shut the local Server down through
 * `observeRendererCrashes`.
 */
export function installWorkbenchRendererGuards(
    window: BrowserWindow,
    options: Parameters<typeof observeRendererCrashes>[1],
): void {
    installRendererGuards(window, { logger: options.logger });
    observeRendererCrashes(window, options);
}
