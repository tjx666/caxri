import type { ServerEvent, SessionBrowserAuth } from '@caxri/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const workArea = { x: 0, y: 25, width: 1440, height: 875 };

const harness = vi.hoisted(() => {
    let currentAppTarget = new EventTarget();
    let currentNativeThemeTarget = new EventTarget();
    const listenerMap = new WeakMap<(...arguments_: unknown[]) => void, EventListener>();
    let cursor = { x: 100, y: 100 };
    let isWindowFocused = false;
    const windows: FakeHudWindow[] = [];

    const toEventListener = (listener: (...arguments_: unknown[]) => void): EventListener => {
        const existing = listenerMap.get(listener);
        if (existing) return existing;
        const wrapped: EventListener = () => listener();
        listenerMap.set(listener, wrapped);
        return wrapped;
    };

    interface FakeHudWindow {
        destroy: ReturnType<typeof vi.fn>;
        emit: (event: string) => boolean;
        hide: ReturnType<typeof vi.fn>;
        isDestroyed: () => boolean;
        on: (event: string, listener: (...arguments_: unknown[]) => void) => void;
        once: (event: string, listener: (...arguments_: unknown[]) => void) => void;
        setAlwaysOnTop: ReturnType<typeof vi.fn>;
        setBounds: ReturnType<typeof vi.fn>;
        setIgnoreMouseEvents: ReturnType<typeof vi.fn>;
        setVisibleOnAllWorkspaces: ReturnType<typeof vi.fn>;
        showInactive: ReturnType<typeof vi.fn>;
        webContents: { send: ReturnType<typeof vi.fn> };
    }

    const createWindow = (): FakeHudWindow => {
        const target = new EventTarget();
        let isDestroyed = false;
        const win: FakeHudWindow = {
            destroy: vi.fn(() => {
                isDestroyed = true;
                target.dispatchEvent(new Event('closed'));
            }),
            emit: (event) => target.dispatchEvent(new Event(event)),
            hide: vi.fn(),
            isDestroyed: () => isDestroyed,
            on: (event, listener) => {
                target.addEventListener(event, toEventListener(listener));
            },
            once: (event, listener) => {
                target.addEventListener(event, toEventListener(listener), { once: true });
            },
            setAlwaysOnTop: vi.fn(),
            setBounds: vi.fn(),
            setIgnoreMouseEvents: vi.fn(),
            setVisibleOnAllWorkspaces: vi.fn(),
            showInactive: vi.fn(),
            webContents: { send: vi.fn() },
        };
        windows.push(win);
        return win;
    };

    return {
        createWindow,
        emitApp: (event: string) => currentAppTarget.dispatchEvent(new Event(event)),
        emitNativeTheme: (event: string) =>
            currentNativeThemeTarget.dispatchEvent(new Event(event)),
        getCursor: () => cursor,
        getFocusedWindow: () => (isWindowFocused ? {} : null),
        ipcMain: {
            handle: vi.fn(),
            on: vi.fn(),
            removeHandler: vi.fn(),
            removeListener: vi.fn(),
        },
        offApp: (event: string, listener: (...arguments_: unknown[]) => void) =>
            currentAppTarget.removeEventListener(event, toEventListener(listener)),
        onApp: (event: string, listener: (...arguments_: unknown[]) => void) =>
            currentAppTarget.addEventListener(event, toEventListener(listener)),
        offNativeTheme: (event: string, listener: (...arguments_: unknown[]) => void) =>
            currentNativeThemeTarget.removeEventListener(event, toEventListener(listener)),
        onNativeTheme: (event: string, listener: (...arguments_: unknown[]) => void) =>
            currentNativeThemeTarget.addEventListener(event, toEventListener(listener)),
        reset: () => {
            currentAppTarget = new EventTarget();
            currentNativeThemeTarget = new EventTarget();
            cursor = { x: 100, y: 100 };
            isWindowFocused = false;
            windows.length = 0;
            harness.ipcMain.handle.mockClear();
            harness.ipcMain.on.mockClear();
            harness.ipcMain.removeHandler.mockClear();
            harness.ipcMain.removeListener.mockClear();
        },
        setCursor: (next: { x: number; y: number }) => {
            cursor = next;
        },
        setFocusedWindow: (isFocused: boolean) => {
            isWindowFocused = isFocused;
        },
        windows,
    };
});

vi.mock('electron', () => ({
    app: {
        on: (event: string, listener: (...arguments_: unknown[]) => void) =>
            harness.onApp(event, listener),
        removeListener: (event: string, listener: (...arguments_: unknown[]) => void) =>
            harness.offApp(event, listener),
    },
    BrowserWindow: {
        getFocusedWindow: () => harness.getFocusedWindow(),
    },
    ipcMain: harness.ipcMain,
    nativeTheme: {
        on: (event: string, listener: (...arguments_: unknown[]) => void) =>
            harness.onNativeTheme(event, listener),
        removeListener: (event: string, listener: (...arguments_: unknown[]) => void) =>
            harness.offNativeTheme(event, listener),
        shouldUseDarkColors: true,
    },
    screen: {
        getCursorScreenPoint: () => harness.getCursor(),
        getDisplayMatching: () => ({ workArea }),
        getDisplayNearestPoint: () => ({ workArea }),
    },
}));

vi.mock(import('../../auxiliary-window/auxiliary-window'), () => ({
    createAuxiliaryWindow: () => harness.createWindow() as never,
}));

import { BROWSER_AUTH_HUD_CHANNELS } from '../../../shared/browser-auth-hud';
import { computeBrowserAuthHudBounds } from '../layout';
import { createBrowserAuthHudController } from '../window';

function signalEvent(cards: Record<string, SessionBrowserAuth>): ServerEvent {
    return {
        event: 'terminal.sessionSignalsChanged',
        payload: {
            sessions: Object.fromEntries(
                Object.entries(cards).map(([sessionId, browserAuth]) => [
                    sessionId,
                    { browserAuth },
                ]),
            ),
        },
    };
}

function auth(id: string, since: number): SessionBrowserAuth {
    return {
        id,
        kind: 'login',
        host: 'auth.example.com',
        command: 'cli login',
        cwd: '~/demo',
        sessionTitle: 'Demo',
        projectTitle: 'demo',
        pid: 123,
        isRequesterAlive: true,
        since,
    };
}

describe('createBrowserAuthHudController', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        harness.reset();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('passes skipTransformProcessType: true so macOS preserves Foreground process type', () => {
        const controller = createBrowserAuthHudController({
            currentDirectory: '/caxri/out/main',
            enabled: true,
            isPackaged: false,
            isSessionShown: () => false,
            loadLanguage: () => Promise.resolve(null),
            loadTheme: () => Promise.resolve({} as never),
            logger: () => {},
            rendererUrl: 'http://localhost:5173',
        });

        controller.observe(signalEvent({ s1: auth('c1', 9_000) }));
        const win = harness.windows[0];
        expect(win).toBeDefined();
        expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
        expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
            visibleOnFullScreen: true,
            skipTransformProcessType: true,
        });
        controller.dispose();
    });

    it('hides immediately on window focus and restores after debounced blur', () => {
        const controller = createBrowserAuthHudController({
            currentDirectory: '/caxri/out/main',
            enabled: true,
            isPackaged: false,
            isSessionShown: () => false,
            loadLanguage: () => Promise.resolve(null),
            loadTheme: () => Promise.resolve({} as never),
            logger: () => {},
            rendererUrl: 'http://localhost:5173',
        });

        controller.observe(signalEvent({ s1: auth('c1', 9_000) }));
        const win = harness.windows[0];
        win.emit('ready-to-show');
        expect(win.showInactive).toHaveBeenCalledTimes(1);

        harness.setFocusedWindow(true);
        harness.emitApp('browser-window-focus');
        expect(win.hide).toHaveBeenCalledTimes(1);

        // A blur followed quickly by focus (switching between Caxri windows) cancels the re-show.
        harness.setFocusedWindow(false);
        harness.emitApp('browser-window-blur');
        vi.advanceTimersByTime(25);
        harness.setFocusedWindow(true);
        harness.emitApp('browser-window-focus');
        vi.advanceTimersByTime(100);
        expect(win.showInactive).toHaveBeenCalledTimes(1);

        harness.setFocusedWindow(false);
        harness.emitApp('browser-window-blur');
        vi.advanceTimersByTime(50);
        expect(win.showInactive).toHaveBeenCalledTimes(2);
        controller.dispose();
    });

    it('tracks cursor proximity only while visible and avoids redundant IPC updates', () => {
        const controller = createBrowserAuthHudController({
            currentDirectory: '/caxri/out/main',
            enabled: true,
            isPackaged: false,
            isSessionShown: () => false,
            loadLanguage: () => Promise.resolve(null),
            loadTheme: () => Promise.resolve({} as never),
            logger: () => {},
            rendererUrl: 'http://localhost:5173',
        });

        controller.observe(signalEvent({ s1: auth('c1', 9_000) }));
        const win = harness.windows[0];
        win.emit('ready-to-show');
        win.webContents.send.mockClear();

        const bounds = computeBrowserAuthHudBounds(workArea, 1);
        harness.setCursor({ x: bounds.x + 100, y: bounds.y + 50 });
        vi.advanceTimersByTime(80);
        expect(win.webContents.send).toHaveBeenCalledTimes(1);
        expect(win.webContents.send).toHaveBeenLastCalledWith(
            BROWSER_AUTH_HUD_CHANNELS.stateChanged,
            expect.objectContaining({ isCursorNear: true }),
        );

        // Repeated ticks at the same position do not resend.
        vi.advanceTimersByTime(160);
        expect(win.webContents.send).toHaveBeenCalledTimes(1);

        // Moving away restores opacity state.
        harness.setCursor({ x: 10, y: 10 });
        vi.advanceTimersByTime(80);
        expect(win.webContents.send).toHaveBeenCalledTimes(2);
        expect(win.webContents.send).toHaveBeenLastCalledWith(
            BROWSER_AUTH_HUD_CHANNELS.stateChanged,
            expect.objectContaining({ isCursorNear: false }),
        );

        // Hiding stops polling.
        harness.setFocusedWindow(true);
        harness.emitApp('browser-window-focus');
        win.webContents.send.mockClear();
        harness.setCursor({ x: bounds.x + 100, y: bounds.y + 50 });
        vi.advanceTimersByTime(400);
        expect(win.webContents.send).not.toHaveBeenCalled();

        controller.dispose();
    });

    it('serves and pushes live themes to the trusted window and cleans up listeners on dispose', async () => {
        const theme = { name: 'Dark' };
        const loadTheme = vi.fn(() => Promise.resolve(theme as never));
        const loadLanguage = vi.fn(() => Promise.resolve('en' as const));
        const controller = createBrowserAuthHudController({
            currentDirectory: '/caxri/out/main',
            enabled: true,
            isPackaged: false,
            isSessionShown: () => false,
            loadLanguage,
            loadTheme,
            logger: () => {},
            rendererUrl: 'http://localhost:5173',
        });

        controller.observe(signalEvent({ s1: auth('c1', 9_000) }));
        const win = harness.windows[0];
        win.emit('ready-to-show');
        win.webContents.send.mockClear();

        const themeHandler = harness.ipcMain.handle.mock.calls.find(
            ([channel]) => channel === BROWSER_AUTH_HUD_CHANNELS.theme,
        )?.[1] as ((event: { sender: unknown }) => Promise<unknown>) | undefined;
        expect(themeHandler).toBeTypeOf('function');
        expect(() => themeHandler!({ sender: {} })).toThrow(
            'Untrusted Browser Auth HUD IPC sender',
        );
        await expect(themeHandler!({ sender: win.webContents })).resolves.toBe(theme);

        const nextTheme = { name: 'Light' };
        loadTheme.mockResolvedValue(nextTheme as never);
        controller.observe({ event: 'theme.changed' } as unknown as ServerEvent);
        await vi.waitFor(() =>
            expect(win.webContents.send).toHaveBeenCalledWith(
                BROWSER_AUTH_HUD_CHANNELS.themeChanged,
                nextTheme,
            ),
        );

        win.webContents.send.mockClear();
        controller.observe({ event: 'settings.changed' } as unknown as ServerEvent);
        await vi.waitFor(() => {
            expect(win.webContents.send).toHaveBeenCalledWith(
                BROWSER_AUTH_HUD_CHANNELS.languageChanged,
                'en',
            );
            expect(win.webContents.send).toHaveBeenCalledWith(
                BROWSER_AUTH_HUD_CHANNELS.themeChanged,
                nextTheme,
            );
        });

        win.webContents.send.mockClear();
        harness.emitNativeTheme('updated');
        await vi.waitFor(() =>
            expect(win.webContents.send).toHaveBeenCalledWith(
                BROWSER_AUTH_HUD_CHANNELS.themeChanged,
                nextTheme,
            ),
        );

        controller.dispose();
        loadTheme.mockClear();
        harness.emitNativeTheme('updated');
        expect(loadTheme).not.toHaveBeenCalled();
        expect(harness.ipcMain.removeHandler).toHaveBeenCalledWith(BROWSER_AUTH_HUD_CHANNELS.theme);
    });
});
