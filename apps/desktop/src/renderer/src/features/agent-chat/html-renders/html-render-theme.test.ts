import { draculaTheme, HTML_RENDER_THEME_VARIABLES, vscodeLightPlusTheme } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { buildHtmlRenderThemePayload, htmlRenderTypographyKey } from './html-render-theme';

describe('buildHtmlRenderThemePayload', () => {
    it('maps every canonical --caxri-* token for dark and light themes', () => {
        const dark = buildHtmlRenderThemePayload(draculaTheme, {});
        expect(dark.mode).toBe('dark');
        for (const name of HTML_RENDER_THEME_VARIABLES) {
            expect(dark.tokens[name]).toBeTruthy();
        }
        expect(dark.tokens['--caxri-background']).toBe(draculaTheme.colors.background);
        expect(dark.tokens['--caxri-accent']).toBe(draculaTheme.colors.accent);

        const light = buildHtmlRenderThemePayload(vscodeLightPlusTheme, {});
        expect(light.mode).toBe('light');
        expect(light.tokens['--caxri-background']).toBe(vscodeLightPlusTheme.colors.background);
        expect(light.tokens['--caxri-foreground']).toBe(vscodeLightPlusTheme.colors.foreground);
    });

    it('falls back to Dracula when theme is undefined and sanitizes custom fonts', () => {
        const payload = buildHtmlRenderThemePayload(undefined, {
            workbenchFontFamily: 'Inter',
            editorFontFamily: 'JetBrains Mono; color: red',
        });
        expect(payload.mode).toBe('dark');
        expect(payload.tokens['--caxri-background']).toBe(draculaTheme.colors.background);
        expect(payload.tokens['--caxri-font-sans']).toContain('Inter');
        expect(payload.tokens['--caxri-font-mono']).not.toContain(';');
    });

    it('builds stable typography cache keys', () => {
        expect(htmlRenderTypographyKey({})).toBe(htmlRenderTypographyKey({}));
        expect(htmlRenderTypographyKey({ workbenchFontFamily: 'Inter' })).not.toBe(
            htmlRenderTypographyKey({ editorFontFamily: 'Inter' }),
        );
    });
});
