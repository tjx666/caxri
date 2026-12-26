import type { HtmlRenderThemePayload } from '@caxri/protocol';
import { draculaTheme } from '@caxri/protocol';

import type { MobileTheme } from '../../../theme/tokens';

/**
 * Projects Mobile's active theme palette onto the 14 public `--caxri-*` variables for the fullscreen HTML card viewer.
 */
export function buildMobileHtmlRenderThemePayload(theme: MobileTheme): HtmlRenderThemePayload {
    return {
        mode: 'dark',
        tokens: {
            '--caxri-background': theme.background,
            '--caxri-surface': theme.surface,
            '--caxri-elevated': theme.elevated,
            '--caxri-foreground': theme.text,
            '--caxri-muted': theme.muted,
            '--caxri-border': theme.border,
            '--caxri-accent': theme.primary,
            '--caxri-accent-foreground': theme.primaryForeground,
            '--caxri-success': theme.success,
            '--caxri-warning': theme.warning,
            '--caxri-danger': theme.danger,
            '--caxri-chart': draculaTheme.colors.chart,
            '--caxri-font-sans': "system-ui, -apple-system, 'Segoe UI', sans-serif",
            '--caxri-font-mono': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        },
    };
}
