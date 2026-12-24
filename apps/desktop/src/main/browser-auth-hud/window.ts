import { join } from 'node:path';
import process from 'node:process';

import type { AppLocale, ServerEvent, SessionSignals } from '@caxri/protocol';
import {
    CaxriError,
    isRendererErrorKind,
    logEventCatalog,
    RENDERER_ERROR_CHANNELS,
} from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { ipcMain, screen } from 'electron';

import type { BrowserAuthHudState } from '../../shared/browser-auth-hud';
import { BROWSER_AUTH_HUD_CHANNELS } from '../../shared/browser-auth-hud';
import { createAuxiliaryWindow } from '../auxiliary-window/auxiliary-window';
import { mainLocale } from '../locale';
import { resolveRendererEntryUrl } from '../renderer-entry';
import { computeBrowserAuthHudBounds, selectVisibleHudCards } from './layout';

const IDLE_DESTROY_DELAY_MS = 5_000;

export interface BrowserAuthHudController {
    dispose(): void;
    observe(event: ServerEvent): void;
}

interface BrowserAuthHudControllerOptions {
    currentDirectory: string;
    enabled?: boolean;
    isPackaged: boolean;
    isSessionShown: (sessionId: string) => boolean;
    loadLanguage: () => Promise<AppLocale | null>;
    logger: () => StructuredLogger | undefined;
    rendererUrl?: string;
}

function areHudStatesEqual(left: BrowserAuthHudState, right: BrowserAuthHudState): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Owns the non-activating, click-through top-center floating HUD shown on macOS when a background Session opens an
 * external browser page (OAuth device login, approval link, or web page). Matches the visual ergonomics of the
 * standalone helper card while keeping zero idle memory by destroying the BrowserWindow shortly after it hides.
 */
export function createBrowserAuthHudController(
    options: BrowserAuthHudControllerOptions,
): BrowserAuthHudController {
    const enabled =
        options.enabled ?? (process.platform === 'darwin' && process.env.CAXRI_E2E !== '1');
    if (!enabled) return { dispose: () => {}, observe: () => {} };

    let isDisposed = false;
    let window: BrowserWindow | undefined;
    let isWindowReady = false;
    let lastSignals: SessionSignals | undefined;
    let currentState: BrowserAuthHudState = { cards: [] };
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    let destroyTimer: ReturnType<typeof setTimeout> | undefined;
    let isIpcInstalled = false;

    const assertTrustedSender = (sender: unknown): void => {
        if (!window || window.isDestroyed() || sender !== window.webContents)
            throw new CaxriError('PATH_DENIED', 'Untrusted Browser Auth HUD IPC sender');
    };

    const handleGetState = (event: IpcMainInvokeEvent): BrowserAuthHudState => {
        assertTrustedSender(event.sender);
        return currentState;
    };

    const handleGetLanguage = async (event: IpcMainInvokeEvent): Promise<AppLocale | null> => {
        assertTrustedSender(event.sender);
        try {
            return await options.loadLanguage();
        } catch {
            return null;
        }
    };

    const handleRendererError = (event: IpcMainEvent, rawKind: unknown): void => {
        if (!window || window.isDestroyed() || event.sender !== window.webContents) return;
        if (!isRendererErrorKind(rawKind)) return;
        options
            .logger()
            ?.write(
                'error',
                rawKind === 'page-exception'
                    ? logEventCatalog.browserAuthHud.pageException
                    : logEventCatalog.browserAuthHud.unhandledRejection,
                { fields: { code: rawKind } },
            );
    };

    const installIpc = (): void => {
        if (isIpcInstalled) return;
        isIpcInstalled = true;
        ipcMain.handle(BROWSER_AUTH_HUD_CHANNELS.getState, handleGetState);
        ipcMain.handle(BROWSER_AUTH_HUD_CHANNELS.language, handleGetLanguage);
        ipcMain.on(RENDERER_ERROR_CHANNELS.browserAuthHud, handleRendererError);
    };

    const removeIpc = (): void => {
        if (!isIpcInstalled) return;
        isIpcInstalled = false;
        ipcMain.removeHandler(BROWSER_AUTH_HUD_CHANNELS.getState);
        ipcMain.removeHandler(BROWSER_AUTH_HUD_CHANNELS.language);
        ipcMain.removeListener(RENDERER_ERROR_CHANNELS.browserAuthHud, handleRendererError);
    };

    const clearExpiryTimer = (): void => {
        clearTimeout(expiryTimer);
        expiryTimer = undefined;
    };

    const clearDestroyTimer = (): void => {
        clearTimeout(destroyTimer);
        destroyTimer = undefined;
    };

    const rendererUrl = (): string => {
        const url = new URL(
            resolveRendererEntryUrl({
                currentDirectory: options.currentDirectory,
                isPackaged: options.isPackaged,
                page: 'browser-auth-hud.html',
                rendererUrl: options.rendererUrl,
            }),
        );
        url.searchParams.set('caxri-locale', mainLocale());
        return url.href;
    };

    const applyBoundsAndShow = (target: BrowserWindow, cardCount: number): void => {
        if (target.isDestroyed()) return;
        const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        target.setBounds(computeBrowserAuthHudBounds(display.workArea, cardCount), false);
        target.setAlwaysOnTop(true, 'status');
        target.showInactive();
    };

    const ensureWindow = (): BrowserWindow => {
        if (window && !window.isDestroyed()) return window;
        clearDestroyTimer();
        installIpc();
        isWindowReady = false;
        const fallbackLogger = {
            write: (...arguments_: Parameters<StructuredLogger['write']>) =>
                options.logger()?.write(...arguments_),
        };
        const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        const initialBounds = computeBrowserAuthHudBounds(
            display.workArea,
            Math.max(1, currentState.cards.length),
        );
        const created = createAuxiliaryWindow({
            browserWindow: {
                ...initialBounds,
                type: 'panel',
                frame: false,
                transparent: true,
                backgroundColor: '#00000000',
                hasShadow: false,
                resizable: false,
                movable: false,
                minimizable: false,
                maximizable: false,
                closable: false,
                fullscreenable: false,
                focusable: false,
                skipTaskbar: true,
                alwaysOnTop: true,
                webPreferences: {
                    preload: join(options.currentDirectory, '../preload/browser-auth-hud.cjs'),
                    contextIsolation: true,
                    nodeIntegration: false,
                    sandbox: true,
                },
            },
            events: {
                consoleError: logEventCatalog.browserAuthHud.consoleError,
                preloadError: logEventCatalog.browserAuthHud.preloadError,
                renderProcessCrashLoop: logEventCatalog.browserAuthHud.renderProcessCrashLoop,
                renderProcessGone: logEventCatalog.browserAuthHud.renderProcessGone,
                responsive: logEventCatalog.browserAuthHud.responsive,
                unresponsive: logEventCatalog.browserAuthHud.unresponsive,
            },
            logger: fallbackLogger,
            rendererUrl: rendererUrl(),
            showOnReady: false,
        });
        created.setIgnoreMouseEvents(true);
        created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        created.setAlwaysOnTop(true, 'status');
        created.once('ready-to-show', () => {
            if (window !== created || created.isDestroyed()) return;
            isWindowReady = true;
            created.webContents.send(BROWSER_AUTH_HUD_CHANNELS.stateChanged, currentState);
            if (!isDisposed && currentState.cards.length > 0)
                applyBoundsAndShow(created, currentState.cards.length);
        });
        created.on('closed', () => {
            if (window !== created) return;
            window = undefined;
            isWindowReady = false;
        });
        window = created;
        return created;
    };

    const scheduleDestroyIfEmpty = (): void => {
        if (destroyTimer || !window || window.isDestroyed()) return;
        destroyTimer = setTimeout(() => {
            destroyTimer = undefined;
            if (!window || currentState.cards.length > 0 || window.isDestroyed()) return;
            const target = window;
            window = undefined;
            isWindowReady = false;
            target.destroy();
        }, IDLE_DESTROY_DELAY_MS);
    };

    const sync = (): void => {
        if (isDisposed) return;
        clearExpiryTimer();
        const selection = selectVisibleHudCards(lastSignals, {
            now: Date.now(),
            isSessionShown: options.isSessionShown,
        });
        const nextState: BrowserAuthHudState = { cards: selection.cards };
        const isChanged = !areHudStatesEqual(nextState, currentState);
        currentState = nextState;
        if (currentState.cards.length === 0) {
            if (window && !window.isDestroyed()) {
                if (isWindowReady)
                    window.webContents.send(BROWSER_AUTH_HUD_CHANNELS.stateChanged, currentState);
                window.hide();
                scheduleDestroyIfEmpty();
            }
            return;
        }
        clearDestroyTimer();
        const target = ensureWindow();
        if (isWindowReady) {
            if (isChanged)
                target.webContents.send(BROWSER_AUTH_HUD_CHANNELS.stateChanged, currentState);
            applyBoundsAndShow(target, currentState.cards.length);
        }
        if (selection.nextExpiryMs !== undefined) {
            expiryTimer = setTimeout(() => {
                expiryTimer = undefined;
                sync();
            }, selection.nextExpiryMs + 25);
        }
    };

    const isLiveWindow = (target: BrowserWindow): boolean =>
        !isDisposed && window === target && isWindowReady && !target.isDestroyed();

    const pushLanguage = async (): Promise<void> => {
        const target = window;
        if (isDisposed || !target || !isWindowReady || target.isDestroyed()) return;
        let locale: AppLocale | null;
        try {
            locale = await options.loadLanguage();
        } catch {
            locale = null;
        }
        if (isLiveWindow(target))
            target.webContents.send(BROWSER_AUTH_HUD_CHANNELS.languageChanged, locale);
    };

    return {
        dispose: () => {
            isDisposed = true;
            clearExpiryTimer();
            clearDestroyTimer();
            removeIpc();
            if (window && !window.isDestroyed()) window.destroy();
            window = undefined;
            isWindowReady = false;
        },
        observe: (event) => {
            if (isDisposed) return;
            if (event.event === 'terminal.sessionSignalsChanged') {
                lastSignals = event.payload;
                sync();
                return;
            }
            if (event.event === 'settings.changed') void pushLanguage();
        },
    };
}
