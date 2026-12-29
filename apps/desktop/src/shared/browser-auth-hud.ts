import type {
    AppLocale,
    RendererErrorKind,
    SessionBrowserAuthKind,
    ThemeTokens,
} from '@caxri/protocol';

export const BROWSER_AUTH_HUD_LAYOUT = {
    cardWidth: 528,
    cardHeight: 114,
    cardGap: 10,
    leftOffset: 20,
    bottomOffset: 24,
    shadowPaddingX: 20,
    shadowPaddingTop: 12,
    shadowPaddingBottom: 24,
    maxVisibleCards: 4,
} as const;

export const BROWSER_AUTH_HUD_CHANNELS = {
    getState: 'caxri:browser-auth-hud:get-state',
    stateChanged: 'caxri:browser-auth-hud:state-changed',
    language: 'caxri:browser-auth-hud:language',
    languageChanged: 'caxri:browser-auth-hud:language-changed',
    theme: 'caxri:browser-auth-hud:theme',
    themeChanged: 'caxri:browser-auth-hud:theme-changed',
} as const;

type BrowserAuthHudCardKind = SessionBrowserAuthKind | 'keychain';

export interface BrowserAuthHudCard {
    id: string;
    sessionId: string;
    kind: BrowserAuthHudCardKind;
    host?: string;
    executable?: string;
    userCode?: string;
    command: string;
    cwd: string;
    sessionTitle: string;
    projectTitle: string;
    provider?: string;
    since: number;
}

export interface BrowserAuthHudState {
    cards: BrowserAuthHudCard[];
    hiddenCount?: number;
    isCursorNear?: boolean;
}

export interface BrowserAuthHudBridge {
    reportError(kind: RendererErrorKind): void;
    getState(): Promise<BrowserAuthHudState>;
    onStateChanged(listener: (state: BrowserAuthHudState) => void): () => void;
    language(): Promise<AppLocale | null>;
    onLanguageChanged(listener: (locale: AppLocale | null) => void): () => void;
    theme(): Promise<ThemeTokens>;
    onThemeChanged(listener: (theme: ThemeTokens) => void): () => void;
}
