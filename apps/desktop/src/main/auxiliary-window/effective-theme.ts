import type { SystemColorScheme, ThemeTokens } from '@caxri/protocol';
import { resolveEffectiveTheme } from '@caxri/protocol';
import { nativeTheme } from 'electron';

import type { DesktopServerConnection } from '../connection/server-connection';

/**
 * Match `mainWindowChromeOptions` fallbacks: Dracula (`#282a36`) in dark appearance, Light+ (`#ffffff`) in light.
 */
const DARK_FALLBACK_BACKGROUND = '#282a36';
const LIGHT_FALLBACK_BACKGROUND = '#ffffff';
const HEX_BACKGROUND_PATTERN = /^#[\da-f]{6}$/i;

const themeBackgroundCache: { value: string | undefined } = { value: undefined };

export function systemScheme(): SystemColorScheme {
    try {
        return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    } catch {
        // Unit tests that mock `electron` without `nativeTheme` throw on the missing mock export.
        return 'dark';
    }
}

/**
 * Records the latest resolved theme's canvas background so newly opened auxiliary windows start on the active theme
 * without flashing the wrong polarity before their Renderer mounts.
 */
export function rememberEffectiveThemeBackground(theme: ThemeTokens | undefined): void {
    const background = theme?.colors.background;
    if (background && HEX_BACKGROUND_PATTERN.test(background)) {
        themeBackgroundCache.value = background;
    }
}

/**
 * Clears the cached theme background (used by unit tests).
 */
export function clearCachedEffectiveThemeBackground(): void {
    themeBackgroundCache.value = undefined;
}

/**
 * Resolves an opaque `BrowserWindow` `backgroundColor` for auxiliary windows from an explicit theme, the last resolved
 * effective theme, or the current system color scheme fallback (`#282a36` / `#ffffff`).
 */
export function auxiliaryWindowBackgroundColor(theme?: ThemeTokens): string {
    const candidate = theme?.colors.background ?? themeBackgroundCache.value;
    if (candidate && HEX_BACKGROUND_PATTERN.test(candidate)) return candidate;
    return systemScheme() === 'dark' ? DARK_FALLBACK_BACKGROUND : LIGHT_FALLBACK_BACKGROUND;
}

/**
 * The theme an auxiliary window opens with: the persisted theme, or the preset paired with the system appearance while
 * "Follow system appearance" is on. Each window reads it at open and again on every theme refresh.
 */
export async function effectiveTheme(supervisor: DesktopServerConnection): Promise<ThemeTokens> {
    const [{ value: theme, imported }, { value: settings }] = await Promise.all([
        supervisor.request('theme.get'),
        supervisor.request('settings.get'),
    ]);
    const resolved = resolveEffectiveTheme(theme, settings, systemScheme(), imported);
    rememberEffectiveThemeBackground(resolved);
    return resolved;
}
