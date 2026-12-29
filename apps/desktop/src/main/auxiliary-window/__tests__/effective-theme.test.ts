import type { ThemeTokens } from '@caxri/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

const appearance = vi.hoisted(() => ({
    shouldUseDarkColors: true,
}));

vi.mock('electron', () => ({
    nativeTheme: {
        get shouldUseDarkColors() {
            return appearance.shouldUseDarkColors;
        },
    },
}));

import {
    auxiliaryWindowBackgroundColor,
    clearCachedEffectiveThemeBackground,
    rememberEffectiveThemeBackground,
} from '../effective-theme';

function themeWithBackground(background: string): ThemeTokens {
    return { colors: { background } } as ThemeTokens;
}

describe('auxiliaryWindowBackgroundColor', () => {
    afterEach(() => {
        clearCachedEffectiveThemeBackground();
        appearance.shouldUseDarkColors = true;
    });

    it('falls back to dark or light appearance defaults when no theme is cached', () => {
        appearance.shouldUseDarkColors = true;
        expect(auxiliaryWindowBackgroundColor()).toBe('#282a36');

        appearance.shouldUseDarkColors = false;
        expect(auxiliaryWindowBackgroundColor()).toBe('#ffffff');
    });

    it('uses the cached effective theme background and lets an explicit theme win', () => {
        appearance.shouldUseDarkColors = true;
        rememberEffectiveThemeBackground(themeWithBackground('#f7f7f7'));
        expect(auxiliaryWindowBackgroundColor()).toBe('#f7f7f7');
        expect(auxiliaryWindowBackgroundColor(themeWithBackground('#101218'))).toBe('#101218');
    });

    it('ignores invalid background colors and falls back safely', () => {
        appearance.shouldUseDarkColors = false;
        rememberEffectiveThemeBackground(themeWithBackground('not-a-hex'));
        expect(auxiliaryWindowBackgroundColor()).toBe('#ffffff');
    });
});
