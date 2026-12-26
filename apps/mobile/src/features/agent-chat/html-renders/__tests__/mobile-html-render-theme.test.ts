import { HTML_RENDER_THEME_VARIABLES } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { mobileTheme } from '../../../../theme/tokens';
import { buildMobileHtmlRenderThemePayload } from '../mobile-html-render-theme';

describe('buildMobileHtmlRenderThemePayload', () => {
    it('maps every canonical --caxri-* token from the mobile theme', () => {
        const payload = buildMobileHtmlRenderThemePayload(mobileTheme);
        expect(payload.mode).toBe('dark');
        for (const name of HTML_RENDER_THEME_VARIABLES) {
            expect(payload.tokens[name]).toBeTruthy();
        }
        expect(payload.tokens['--caxri-background']).toBe(mobileTheme.background);
        expect(payload.tokens['--caxri-accent']).toBe(mobileTheme.primary);
        expect(payload.tokens['--caxri-accent-foreground']).toBe(mobileTheme.primaryForeground);
    });
});
