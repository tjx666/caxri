import type { HtmlRenderThemePayload, ThemeTokens } from '@caxri/protocol';
import { draculaTheme, themeColorScheme } from '@caxri/protocol';
import { cssFontFamilyEntry } from '@caxri/utils';

import { readableForeground } from '../../../lib/theme-css';

const DEFAULT_SANS_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const DEFAULT_MONO_STACK = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const MAX_CSS_VALUE_LENGTH = 256;
const UNSAFE_CSS_VALUE_PATTERN = /[;{}<>\n\r]/u;

export interface HtmlRenderFontSettings {
    workbenchFontFamily?: string;
    editorFontFamily?: string;
}

function safeCssFontStack(custom: string | undefined, fallback: string): string {
    const entry = cssFontFamilyEntry(custom);
    if (!entry) return fallback;
    const combined = `${entry}, ${fallback}`;
    if (combined.length > MAX_CSS_VALUE_LENGTH || UNSAFE_CSS_VALUE_PATTERN.test(combined)) {
        return fallback;
    }
    return combined;
}

function safeColor(value: string, fallback: string): string {
    if (!value || value.length > MAX_CSS_VALUE_LENGTH || UNSAFE_CSS_VALUE_PATTERN.test(value)) {
        return fallback;
    }
    return value;
}

/**
 * Projects the active Workbench theme and font settings onto the 14 public `--caxri-*` variables injected into inline
 * Agent Chat HTML cards.
 */
export function buildHtmlRenderThemePayload(
    theme: ThemeTokens | undefined,
    fonts: HtmlRenderFontSettings,
): HtmlRenderThemePayload {
    const resolved = theme ?? draculaTheme;
    const fallback = draculaTheme.colors;
    return {
        mode: themeColorScheme(resolved),
        tokens: {
            '--caxri-background': safeColor(resolved.colors.background, fallback.background),
            '--caxri-surface': safeColor(resolved.colors.surface, fallback.surface),
            '--caxri-elevated': safeColor(resolved.colors.elevated, fallback.elevated),
            '--caxri-foreground': safeColor(resolved.colors.foreground, fallback.foreground),
            '--caxri-muted': safeColor(resolved.colors.muted, fallback.muted),
            '--caxri-border': safeColor(resolved.colors.border, fallback.border),
            '--caxri-accent': safeColor(resolved.colors.accent, fallback.accent),
            '--caxri-accent-foreground': safeColor(
                readableForeground(resolved.colors.accent, resolved),
                fallback.background,
            ),
            '--caxri-success': safeColor(resolved.colors.success, fallback.success),
            '--caxri-warning': safeColor(resolved.colors.warning, fallback.warning),
            '--caxri-danger': safeColor(resolved.colors.danger, fallback.danger),
            '--caxri-chart': safeColor(resolved.colors.chart, fallback.chart),
            '--caxri-font-sans': safeCssFontStack(fonts.workbenchFontFamily, DEFAULT_SANS_STACK),
            '--caxri-font-mono': safeCssFontStack(fonts.editorFontFamily, DEFAULT_MONO_STACK),
        },
    };
}

export function htmlRenderTypographyKey(fonts: HtmlRenderFontSettings): string {
    return `${fonts.workbenchFontFamily ?? ''}\u{0}${fonts.editorFontFamily ?? ''}`;
}
