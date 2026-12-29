import { join } from 'node:path';
import process from 'node:process';

import type { AppLocale, ServerEvent, SessionSignals, ThemeTokens } from '@caxri/protocol';
import {
    CaxriError,
    isRendererErrorKind,
    logEventCatalog,
    RENDERER_ERROR_CHANNELS,
} from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import type { IpcMainEvent, IpcMainInvokeEvent, Rectangle } from 'electron';
import { app, BrowserWindow, ipcMain, nativeTheme, screen } from 'electron';

import type { BrowserAuthHudState } from '../../shared/browser-auth-hud';
import { BROWSER_AUTH_HUD_CHANNELS } from '../../shared/browser-auth-hud';
import { createAuxiliaryWindow } from '../auxiliary-window/auxiliary-window';
import { mainLocale } from '../locale';
import { resolveRendererEntryUrl } from '../renderer-entry';
import {
    computeBrowserAuthHudBounds,
    isCursorNearHudCards,
    maxVisibleHudCardsForWorkArea,
    selectVisibleHudCards,
} from './layout';

const IDLE_DESTROY_DELAY_MS = 5_000;
const FOCUS_BLUR_DEBOUNCE_MS = 50;
const CURSOR_POLL_INTERVAL_MS = 80;

export interface BrowserAuthHudController {
    dispose(): void;
    observe(event: ServerEvent): void;
}

interface BrowserAuthHudControllerOptions {
    currentDirectory: string;
    enabled?: boolean;
    isAppFocused?: () => boolean;
    isPackaged: boolean;
    isQuitting?: () => boolean;
    isSessionShown: (sessionId: string) => boolean;
    loadLanguage: () => Promise<AppLocale | null>;
    loadTheme: () => Promise<ThemeTokens>;
    logger: () => StructuredLogger | undefined;
    rendererUrl?: string;
}

function areHudStatesEqual(left: BrowserAuthHudState, right: BrowserAuthHudState): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Owns the non-activating, click-through bottom-left floating HUD shown on macOS when a background Session opens an
 * external browser page (OAuth device login, approval link, or web page) or raises a macOS Keychain access dialog.
 * Matches the visual ergonomics of the standalone helper card while avoiding browser top-center prompts, auto-hiding
 * when Caxri gains focus, fading on cursor proximity, and keeping zero idle memory by destroying the BrowserWindow
 * shortly after it hides.
 */
export function createBrowserAuthHudController(
    options: BrowserAuthHudControllerOptions,
): BrowserAuthHudController {
    const enabled =
        options.enabled ?? (process.platform === 'darwin' && process.env.CAXRI_E2E !== '1');
    if (!enabled) return { dispose: () => {}, observe: () => {} };

    const isAppFocused = options.isAppFocused ?? (() => BrowserWindow.getFocusedWindow() !== null);
    let isDisposed = false;
    let window: BrowserWindow | undefined;
    let isWindowReady = false;
    let isShown = false;
    let lastBounds: Rectangle | undefined;
    let lastCardCount = 0;
    let isLastHasOverflow = false;
    let previousCardIds = new Set<string>();
    let lastSignals: SessionSignals | undefined;
    let currentState: BrowserAuthHudState = {
        cards: [],
        hiddenCount: 0,
        isCursorNear: false,
    };
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    let destroyTimer: ReturnType<typeof setTimeout> | undefined;
    let blurTimer: ReturnType<typeof setTimeout> | undefined;
    let cursorTimer: ReturnType<typeof setInterval> | undefined;
    let isIpcInstalled = false;
    let isScreenSubscribed = false;

    const currentDisplay = () =>
        isShown && lastBounds
            ? screen.getDisplayMatching(lastBounds)
            : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

    const displayChangeHandler: { current: (() => void) | undefined } = { current: undefined };

    const handleDisplayChange = (): void => {
        displayChangeHandler.current?.();
    };

    const subscribeScreen = (): void => {
        if (isScreenSubscribed) return;
        isScreenSubscribed = true;
        screen.on('display-metrics-changed', handleDisplayChange);
        screen.on('display-removed', handleDisplayChange);
    };

    const unsubscribeScreen = (): void => {
        if (!isScreenSubscribed) return;
        isScreenSubscribed = false;
        screen.removeListener('display-metrics-changed', handleDisplayChange);
        screen.removeListener('display-removed', handleDisplayChange);
    };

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

    const handleGetTheme = (event: IpcMainInvokeEvent): Promise<ThemeTokens> => {
        assertTrustedSender(event.sender);
        return options.loadTheme();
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
        ipcMain.handle(BROWSER_AUTH_HUD_CHANNELS.theme, handleGetTheme);
        ipcMain.on(RENDERER_ERROR_CHANNELS.browserAuthHud, handleRendererError);
    };

    const removeIpc = (): void => {
        if (!isIpcInstalled) return;
        isIpcInstalled = false;
        ipcMain.removeHandler(BROWSER_AUTH_HUD_CHANNELS.getState);
        ipcMain.removeHandler(BROWSER_AUTH_HUD_CHANNELS.language);
        ipcMain.removeHandler(BROWSER_AUTH_HUD_CHANNELS.theme);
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

    const clearBlurTimer = (): void => {
        clearTimeout(blurTimer);
        blurTimer = undefined;
    };

    const stopCursorTimer = (): void => {
        clearInterval(cursorTimer);
        cursorTimer = undefined;
    };

    const syncCursorProximity = (): void => {
        if (
            isDisposed ||
            !window ||
            !isWindowReady ||
            !lastBounds ||
            currentState.cards.length === 0 ||
            window.isDestroyed()
        )
            return;
        const isCursorNear = isCursorNearHudCards(screen.getCursorScreenPoint(), lastBounds);
        if (isCursorNear === currentState.isCursorNear) return;
        currentState = { ...currentState, isCursorNear };
        window.webContents.send(BROWSER_AUTH_HUD_CHANNELS.stateChanged, currentState);
    };

    const ensureCursorTimer = (): void => {
        if (
            cursorTimer ||
            isDisposed ||
            !isWindowReady ||
            !lastBounds ||
            currentState.cards.length === 0
        )
            return;
        cursorTimer = setInterval(syncCursorProximity, CURSOR_POLL_INTERVAL_MS);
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

    const applyBoundsAndShow = (
        target: BrowserWindow,
        cardCount: number,
        hasOverflowPill: boolean,
        display = currentDisplay(),
    ): void => {
        if (target.isDestroyed()) return;
        const cursor = screen.getCursorScreenPoint();
        const bounds = computeBrowserAuthHudBounds(display.workArea, cardCount, hasOverflowPill);
        lastBounds = bounds;
        lastCardCount = cardCount;
        isLastHasOverflow = hasOverflowPill;
        const isCursorNear = isCursorNearHudCards(cursor, bounds);
        if (isCursorNear !== currentState.isCursorNear) {
            currentState = { ...currentState, isCursorNear };
            if (isWindowReady)
                target.webContents.send(BROWSER_AUTH_HUD_CHANNELS.stateChanged, currentState);
        }
        target.setBounds(bounds, false);
        target.setAlwaysOnTop(true, 'status');
        target.showInactive();
        isShown = true;
        ensureCursorTimer();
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
            (currentState.hiddenCount ?? 0) > 0,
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
            isQuitting: () => isDisposed || (options.isQuitting?.() ?? false),
            logger: fallbackLogger,
            rendererUrl: rendererUrl(),
            showOnReady: false,
        });
        created.setIgnoreMouseEvents(true);
        // `skipTransformProcessType: true` is required on macOS: without it Electron calls `DockHide()` and demotes
        // the entire Caxri app to `UIElement`, breaking its Dock icon and native fullscreen menu bar ownership.
        // `type: 'panel'` already uses `ElectronNSPanel` (`NSWindowStyleMaskNonactivatingPanel` +
        // `FullScreenAuxiliary`) to float over fullscreen Spaces without transforming the process type.
        created.setVisibleOnAllWorkspaces(true, {
            visibleOnFullScreen: true,
            skipTransformProcessType: true,
        });
        created.setAlwaysOnTop(true, 'status');
        created.once('ready-to-show', () => {
            if (window !== created || created.isDestroyed()) return;
            isWindowReady = true;
            if (!isDisposed && currentState.cards.length > 0) {
                const cursor = screen.getCursorScreenPoint();
                const display = screen.getDisplayNearestPoint(cursor);
                const hasOverflow = (currentState.hiddenCount ?? 0) > 0;
                const bounds = computeBrowserAuthHudBounds(
                    display.workArea,
                    currentState.cards.length,
                    hasOverflow,
                );
                currentState = {
                    ...currentState,
                    isCursorNear: isCursorNearHudCards(cursor, bounds),
                };
                created.webContents.send(BROWSER_AUTH_HUD_CHANNELS.stateChanged, currentState);
                applyBoundsAndShow(created, currentState.cards.length, hasOverflow, display);
                return;
            }
            created.webContents.send(BROWSER_AUTH_HUD_CHANNELS.stateChanged, currentState);
        });
        created.on('closed', () => {
            if (window !== created) return;
            stopCursorTimer();
            unsubscribeScreen();
            window = undefined;
            isWindowReady = false;
            isShown = false;
            lastBounds = undefined;
            lastCardCount = 0;
            isLastHasOverflow = false;
            previousCardIds = new Set();
        });
        subscribeScreen();
        window = created;
        return created;
    };

    const scheduleDestroyIfEmpty = (): void => {
        if (destroyTimer || !window || window.isDestroyed()) return;
        destroyTimer = setTimeout(() => {
            destroyTimer = undefined;
            if (!window || currentState.cards.length > 0 || window.isDestroyed()) return;
            const target = window;
            stopCursorTimer();
            unsubscribeScreen();
            window = undefined;
            isWindowReady = false;
            isShown = false;
            lastBounds = undefined;
            lastCardCount = 0;
            isLastHasOverflow = false;
            previousCardIds = new Set();
            target.destroy();
        }, IDLE_DESTROY_DELAY_MS);
    };

    const selectForWorkArea = (workArea: Rectangle) => {
        const now = Date.now();
        const initial = selectVisibleHudCards(lastSignals, {
            now,
            isAppFocused,
            isSessionShown: options.isSessionShown,
            maxVisibleCards: maxVisibleHudCardsForWorkArea(workArea),
        });
        if (initial.hiddenCount === 0) return initial;
        const overflowCap = maxVisibleHudCardsForWorkArea(workArea, true);
        if (overflowCap >= initial.cards.length) return initial;
        return selectVisibleHudCards(lastSignals, {
            now,
            isAppFocused,
            isSessionShown: options.isSessionShown,
            maxVisibleCards: overflowCap,
        });
    };

    const sync = (isDisplayChange = false): void => {
        if (isDisposed) return;
        clearExpiryTimer();
        const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        let targetDisplay =
            isShown && lastBounds ? screen.getDisplayMatching(lastBounds) : cursorDisplay;
        let selection = selectForWorkArea(targetDisplay.workArea);
        const hasNewCard = selection.cards.some((card) => !previousCardIds.has(card.id));
        if (hasNewCard && !isDisplayChange && isShown && lastBounds) {
            targetDisplay = cursorDisplay;
            selection = selectForWorkArea(targetDisplay.workArea);
        }
        const isEmpty = selection.cards.length === 0;
        const hasOverflow = selection.hiddenCount > 0;
        const nextCursorNear = isEmpty ? false : (currentState.isCursorNear ?? false);
        const nextState: BrowserAuthHudState = {
            cards: selection.cards,
            hiddenCount: selection.hiddenCount,
            isCursorNear: nextCursorNear,
        };
        const isChanged = !areHudStatesEqual(nextState, currentState);
        currentState = nextState;
        if (isEmpty) {
            previousCardIds = new Set();
            stopCursorTimer();
            isShown = false;
            lastBounds = undefined;
            lastCardCount = 0;
            isLastHasOverflow = false;
            if (window && !window.isDestroyed()) {
                if (isWindowReady && isChanged)
                    window.webContents.send(BROWSER_AUTH_HUD_CHANNELS.stateChanged, currentState);
                window.hide();
                scheduleDestroyIfEmpty();
            }
            return;
        }
        previousCardIds = new Set(selection.cards.map((card) => card.id));
        clearDestroyTimer();
        const target = ensureWindow();
        if (isWindowReady) {
            const nextCardCount = currentState.cards.length;
            if (
                isDisplayChange ||
                !isShown ||
                hasNewCard ||
                isLastHasOverflow !== hasOverflow ||
                lastCardCount !== nextCardCount
            ) {
                if (isChanged)
                    target.webContents.send(BROWSER_AUTH_HUD_CHANNELS.stateChanged, currentState);
                applyBoundsAndShow(target, nextCardCount, hasOverflow, targetDisplay);
            } else if (isChanged) {
                target.webContents.send(BROWSER_AUTH_HUD_CHANNELS.stateChanged, currentState);
            }
        }
        if (selection.nextExpiryMs !== undefined) {
            expiryTimer = setTimeout(() => {
                expiryTimer = undefined;
                sync();
            }, selection.nextExpiryMs + 25);
        }
    };

    displayChangeHandler.current = (): void => {
        if (isDisposed || !window || window.isDestroyed()) return;
        sync(true);
    };

    const handleWindowFocus = (): void => {
        clearBlurTimer();
        sync();
    };

    const handleWindowBlur = (): void => {
        clearBlurTimer();
        blurTimer = setTimeout(() => {
            blurTimer = undefined;
            sync();
        }, FOCUS_BLUR_DEBOUNCE_MS);
    };

    app.on('browser-window-focus', handleWindowFocus);
    app.on('browser-window-blur', handleWindowBlur);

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

    const pushTheme = async (): Promise<void> => {
        const target = window;
        if (isDisposed || !target || !isWindowReady || target.isDestroyed()) return;
        let theme: ThemeTokens;
        try {
            theme = await options.loadTheme();
        } catch {
            // Keep the current theme if the Server is temporarily unreachable.
            return;
        }
        if (isLiveWindow(target))
            target.webContents.send(BROWSER_AUTH_HUD_CHANNELS.themeChanged, theme);
    };

    const handleSystemThemeUpdated = (): void => {
        void pushTheme();
    };

    nativeTheme.on('updated', handleSystemThemeUpdated);

    return {
        dispose: () => {
            isDisposed = true;
            clearExpiryTimer();
            clearDestroyTimer();
            clearBlurTimer();
            stopCursorTimer();
            unsubscribeScreen();
            app.removeListener('browser-window-focus', handleWindowFocus);
            app.removeListener('browser-window-blur', handleWindowBlur);
            nativeTheme.removeListener('updated', handleSystemThemeUpdated);
            removeIpc();
            if (window && !window.isDestroyed()) window.destroy();
            window = undefined;
            isWindowReady = false;
            isShown = false;
            lastBounds = undefined;
            lastCardCount = 0;
            isLastHasOverflow = false;
            previousCardIds = new Set();
        },
        observe: (event) => {
            if (isDisposed) return;
            if (event.event === 'terminal.sessionSignalsChanged') {
                lastSignals = event.payload;
                sync();
                return;
            }
            if (event.event === 'settings.changed') {
                void pushLanguage();
                void pushTheme();
                return;
            }
            if (event.event === 'theme.changed') void pushTheme();
        },
    };
}
