import type { AgentUsageGuardSettings, UsageLimit } from '@caxri/protocol';
import {
    currentLimitWindows,
    currentResetCredits,
    formatPlanName,
    isResetCreditExpiringSoon,
    LIMIT_WARNING_PERCENT,
    orderLimitWindowsForDisplay,
    remainingLimitPercent,
    usageGuardThresholdForWindow,
    windowEvenPacePercent,
} from '@caxri/protocol';

import type { Translate } from '../../../i18n';
import { formatCount } from '../../../lib/locale-format';
import {
    limitWindowKey,
    localizedLimitReset,
    localizedLimitWindowLabel,
    localizedLimitWindowName,
    localizedResetCreditExpiry,
} from '../../../lib/usage-format';
import {
    customWindowThresholdPercent,
    usageWindowGuardScope,
} from '../../usage/usage-guard/usage-guard-values';

/**
 * One formatted rate-limit window inside a hover card row, carrying the data needed to render an optional compact
 * even-pace progress bar beneath weekly windows.
 */
interface AgentUsageLimitDisplayWindow {
    key: string;
    /**
     * Window prefix shown inside a grouped model-pool row (`Weekly`, `5-hour`).
     */
    windowName: string;
    /**
     * Formatted summary (`58% left · resets in 4d 21h`).
     */
    value: string;
    remainingPercent: number;
    evenPacePercent?: number;
    isWarning: boolean;
}

/**
 * One row of limit windows in the status-bar hover card: grouped by model pool when the provider reports grouped
 * windows, or one row per window otherwise.
 */
export interface AgentUsageLimitDisplayRow {
    label: string;
    isGrouped: boolean;
    windows: AgentUsageLimitDisplayWindow[];
}

function isNearlySpentLimitWindow(
    window: Pick<UsageLimit['windows'][number], 'scope' | 'usedPercent' | 'windowMinutes'>,
    usageGuard?: AgentUsageGuardSettings,
): boolean {
    if (Math.round(window.usedPercent) >= LIMIT_WARNING_PERCENT) return true;
    if (!usageGuard) return false;
    const scope = usageWindowGuardScope(window);
    const threshold = scope ? usageGuardThresholdForWindow(usageGuard, scope) : null;
    return threshold !== null && window.usedPercent >= threshold;
}

function formatLimitWindowValue(
    limit: UsageLimit,
    window: UsageLimit['windows'][number],
    now: number,
    t: Translate,
    usageGuard?: AgentUsageGuardSettings,
): string {
    const left = t('statusBar.usage.limitLeft', {
        percent: remainingLimitPercent(window.usedPercent),
    });
    const scope = usageWindowGuardScope(window);
    const customThreshold =
        scope && usageGuard
            ? customWindowThresholdPercent(limit.provider, scope, usageGuard)
            : undefined;
    const parts = [left];
    if (window.resetsAt !== undefined) parts.push(localizedLimitReset(window.resetsAt, now, t));
    if (customThreshold !== undefined)
        parts.push(t('statusBar.usage.limitMax', { percent: customThreshold }));
    return parts.join(' · ');
}

/**
 * Structured rate-limit window rows for the status-bar hover card. Providers with grouped quota pools (Antigravity)
 * cluster each pool into one row with Weekly before 5-hour; ungrouped providers render one row per window.
 */
export function agentUsageLimitDisplayRows(
    limit: UsageLimit | undefined,
    now: number,
    t: Translate,
    usageGuard?: AgentUsageGuardSettings,
): AgentUsageLimitDisplayRow[] {
    if (!limit) return [];
    const windows = orderLimitWindowsForDisplay(currentLimitWindows(limit, now));
    if (windows.length === 0) return [];
    const isGroupedProvider = windows.some((window) => window.group);
    const toDisplayWindow = (
        window: UsageLimit['windows'][number],
    ): AgentUsageLimitDisplayWindow => ({
        key: limitWindowKey(window),
        windowName: localizedLimitWindowName(window.windowMinutes, t),
        value: formatLimitWindowValue(limit, window, now, t, usageGuard),
        remainingPercent: remainingLimitPercent(window.usedPercent),
        evenPacePercent: windowEvenPacePercent(window, now),
        isWarning: isNearlySpentLimitWindow(window, usageGuard),
    });
    if (!isGroupedProvider) {
        return windows.map((window) => ({
            label: t('statusBar.usage.limit', {
                window: localizedLimitWindowLabel(window, t),
            }),
            isGrouped: false,
            windows: [toDisplayWindow(window)],
        }));
    }
    const rows: AgentUsageLimitDisplayRow[] = [];
    for (const window of windows) {
        const displayWindow = toDisplayWindow(window);
        if (!window.group) {
            rows.push({
                label: t('statusBar.usage.limit', {
                    window: localizedLimitWindowLabel(window, t),
                }),
                isGrouped: false,
                windows: [displayWindow],
            });
            continue;
        }
        const existing = rows.find((row) => row.isGrouped && row.label === window.group);
        if (existing) existing.windows.push(displayWindow);
        else rows.push({ label: window.group, isGrouped: true, windows: [displayWindow] });
    }
    return rows;
}

/**
 * The hover card's banked-reset row value, e.g. `2 · next expires in 3d 4h`; the count alone when no expiry is known.
 * Undefined while the account holds none.
 */
export function agentUsageResetCreditsValue(
    limit: UsageLimit | undefined,
    now: number,
    t: Translate,
): string | undefined {
    const credits = currentResetCredits(limit, now);
    if (!credits) return undefined;
    const count = formatCount(credits.availableCount, t.locale);
    if (credits.nextExpiresAt === undefined) return count;
    return t('statusBar.usage.resetCreditsValue', {
        count,
        expiry: localizedResetCreditExpiry(credits.nextExpiresAt, now, t),
    });
}

/**
 * The hover card's plain-text account rows: the subscription plan, each live limit window (or grouped pool), banked
 * resets, and how old the reading is. Rows without a value are left out.
 */
export function agentUsageLimitRows(
    limit: UsageLimit | undefined,
    now: number,
    observedAgo: string | undefined,
    t: Translate,
    usageGuard?: AgentUsageGuardSettings,
): Array<{ label: string; value: string }> {
    const rows: Array<{ label: string; value: string }> = [];
    const plan = limit && formatPlanName(limit.provider, limit.planType, limit.rateLimitTier);
    if (plan) rows.push({ label: t('statusBar.usage.plan'), value: plan });
    const displayRows = agentUsageLimitDisplayRows(limit, now, t, usageGuard);
    for (const row of displayRows) {
        if (row.isGrouped) {
            rows.push({
                label: row.label,
                value: row.windows
                    .map((window) => `${window.windowName} · ${window.value}`)
                    .join(' / '),
            });
        } else {
            const first = row.windows.at(0);
            if (first) rows.push({ label: row.label, value: first.value });
        }
    }
    const resetCredits = agentUsageResetCreditsValue(limit, now, t);
    if (resetCredits) rows.push({ label: t('statusBar.usage.resetCredits'), value: resetCredits });
    if (observedAgo && displayRows.length > 0)
        rows.push({ label: t('statusBar.usage.limitsAsOf'), value: observedAgo });
    return rows;
}

/**
 * The tooltip sentence that says why the chip warns when a banked reset is about to expire. Undefined otherwise.
 */
export function agentUsageResetCreditsNote(
    limit: UsageLimit | undefined,
    now: number,
    t: Translate,
): string | undefined {
    const credits = currentResetCredits(limit, now);
    if (credits?.nextExpiresAt === undefined || !isResetCreditExpiringSoon(limit, now))
        return undefined;
    return t('statusBar.usage.resetCreditsExpiringNote', {
        expiry: localizedResetCreditExpiry(credits.nextExpiresAt, now, t),
    });
}
