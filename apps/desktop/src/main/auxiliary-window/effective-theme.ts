import type { SystemColorScheme, ThemeTokens } from '@caxri/protocol';
import { resolveEffectiveTheme } from '@caxri/protocol';
import { nativeTheme } from 'electron';

import type { DesktopServerConnection } from '../connection/server-connection';

export function systemScheme(): SystemColorScheme {
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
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
    return resolveEffectiveTheme(theme, settings, systemScheme(), imported);
}
