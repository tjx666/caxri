import type { AppLocale, RENDERER_ERROR_CHANNELS, ThemeTokens } from '@caxri/protocol';
import { contextBridge, ipcRenderer } from 'electron';

import type { BrowserAuthHudBridge, BrowserAuthHudState } from '../shared/browser-auth-hud';
import { BROWSER_AUTH_HUD_CHANNELS } from '../shared/browser-auth-hud';

/**
 * Kept as an entry-local literal for the same sandboxed-preload chunking reason as the Process Explorer preload.
 */
const rendererErrorChannel: (typeof RENDERER_ERROR_CHANNELS)['browserAuthHud'] =
    'caxri:browser-auth-hud:renderer-error';

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: T) => listener(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.off(channel, handler);
}

const bridge: BrowserAuthHudBridge = {
    reportError: (kind) => ipcRenderer.send(rendererErrorChannel, kind),
    getState: () => ipcRenderer.invoke(BROWSER_AUTH_HUD_CHANNELS.getState),
    onStateChanged: (listener) =>
        subscribe<BrowserAuthHudState>(BROWSER_AUTH_HUD_CHANNELS.stateChanged, listener),
    language: () => ipcRenderer.invoke(BROWSER_AUTH_HUD_CHANNELS.language),
    onLanguageChanged: (listener) =>
        subscribe<AppLocale | null>(BROWSER_AUTH_HUD_CHANNELS.languageChanged, listener),
    theme: () => ipcRenderer.invoke(BROWSER_AUTH_HUD_CHANNELS.theme),
    onThemeChanged: (listener) =>
        subscribe<ThemeTokens>(BROWSER_AUTH_HUD_CHANNELS.themeChanged, listener),
};

contextBridge.exposeInMainWorld('browserAuthHud', bridge);
