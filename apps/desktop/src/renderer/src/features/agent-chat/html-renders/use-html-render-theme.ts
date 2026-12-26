import { useMemo } from 'react';

import type { HtmlRenderThemePayload } from '@caxri/protocol';

import { useSettings, useTheme } from '../../../stores/selectors';
import { buildHtmlRenderThemePayload, htmlRenderTypographyKey } from './html-render-theme';

export interface HtmlRenderThemeState {
    payload: HtmlRenderThemePayload;
    typographyKey: string;
}

/**
 * Returns the live `--caxri-*` theme payload and a stable typography cache key for inline HTML cards.
 */
export function useHtmlRenderTheme(): HtmlRenderThemeState {
    const theme = useTheme();
    const settings = useSettings();
    const workbenchFontFamily = settings?.['workbench.fontFamily'] ?? undefined;
    const editorFontFamily = settings?.['editor.fontFamily'] ?? undefined;
    return useMemo(() => {
        const fonts = { workbenchFontFamily, editorFontFamily };
        return {
            payload: buildHtmlRenderThemePayload(theme, fonts),
            typographyKey: htmlRenderTypographyKey(fonts),
        };
    }, [theme, workbenchFontFamily, editorFontFamily]);
}
