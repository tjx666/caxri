import type { AgentProvider, AgentUsageGuardSettings, UsageLimit } from '@caxri/protocol';
import {
    defaultAgentUsageGuardSettings,
    isCustomUsageGuardThreshold,
    isWeeklyLimitWindow,
    usageGuardThresholdForWindow,
} from '@caxri/protocol';

const FIVE_HOUR_WINDOW_MINUTES = 300;

/**
 * Resolves which usage guard threshold applies to a reported plan limit window, falling back to window duration when
 * the reading omits `scope`.
 */
export function usageWindowGuardScope(
    window: Pick<UsageLimit['windows'][number], 'scope' | 'windowMinutes'>,
): 'session' | 'weekly' | undefined {
    if (window.scope === 'session' || window.scope === 'weekly') return window.scope;
    if (window.windowMinutes === FIVE_HOUR_WINDOW_MINUTES) return 'session';
    if (isWeeklyLimitWindow(window)) return 'weekly';
    return undefined;
}

/**
 * Whether a provider's active usage guard settings differ from its shipped defaults.
 */
export function isProviderUsageGuardModified(
    provider: AgentProvider,
    settings: AgentUsageGuardSettings,
): boolean {
    const defaults = defaultAgentUsageGuardSettings(provider);
    return (
        settings.fiveHourMaxPercent !== defaults.fiveHourMaxPercent ||
        settings.weeklyMaxPercent !== defaults.weeklyMaxPercent
    );
}

/**
 * Position (0..100 from the left) of the custom cap marker on a remaining-percent progress bar, or `undefined` when the
 * window uses the provider's built-in threshold or has no cap.
 */
export function windowCapMarkerPercent(
    provider: AgentProvider,
    window: 'session' | 'weekly',
    settings: AgentUsageGuardSettings,
): number | undefined {
    const threshold = usageGuardThresholdForWindow(settings, window);
    if (threshold === null || !isCustomUsageGuardThreshold(provider, window, threshold))
        return undefined;
    return Math.min(99, Math.max(1, Math.round(100 - threshold)));
}

/**
 * The displayed threshold suffix for a window when it diverges from the provider's default cap, or `undefined` for
 * built-in defaults and disabled caps.
 */
export function customWindowThresholdPercent(
    provider: AgentProvider,
    window: 'session' | 'weekly',
    settings: AgentUsageGuardSettings,
): number | undefined {
    const threshold = usageGuardThresholdForWindow(settings, window);
    return threshold !== null && isCustomUsageGuardThreshold(provider, window, threshold)
        ? threshold
        : undefined;
}
