import { z } from 'zod';

import type { AgentProvider } from '../../agent/agents.js';

export const MIN_USAGE_GUARD_PERCENT = 1;
export const MAX_USAGE_GUARD_PERCENT = 99;

/**
 * Default raw weekly usage (percent) at which Server Core pauses requests and keeps the last percent for a hand-off
 * (issue #2580).
 */
export const DEFAULT_WEEKLY_USAGE_GUARD_PERCENT = 99;

/**
 * Default raw 5-hour usage (percent) at which Server Core pauses an Antigravity model group and keeps the reserve for
 * one compaction before switching to another model group (issue #4339).
 */
export const DEFAULT_ANTIGRAVITY_SESSION_USAGE_GUARD_PERCENT = 97;

/**
 * Per-provider max usage thresholds before Caxri pauses new requests for that window. `null` disables the guard for
 * that window. For providers that split quota by model group (Antigravity), the thresholds apply independently to each
 * group.
 */
export interface AgentUsageGuardSettings {
    fiveHourMaxPercent: number | null;
    weeklyMaxPercent: number | null;
}

export type UsageGuardWindow = 'session' | 'weekly';

const usageGuardPercentSchema = z
    .number()
    .int()
    .min(MIN_USAGE_GUARD_PERCENT)
    .max(MAX_USAGE_GUARD_PERCENT)
    .nullable();

export const agentUsageGuardSettingsSchema = z.object({
    fiveHourMaxPercent: usageGuardPercentSchema,
    weeklyMaxPercent: usageGuardPercentSchema,
});

export const agentUsageGuardSettingsFileSchema = agentUsageGuardSettingsSchema.partial();

/**
 * Default guard thresholds for one Agent provider. Grok Build reports no plan-limit windows, so both default to `null`.
 */
export function defaultAgentUsageGuardSettings(provider: AgentProvider): AgentUsageGuardSettings {
    switch (provider) {
        case 'antigravity':
            return {
                fiveHourMaxPercent: DEFAULT_ANTIGRAVITY_SESSION_USAGE_GUARD_PERCENT,
                weeklyMaxPercent: DEFAULT_WEEKLY_USAGE_GUARD_PERCENT,
            };
        case 'claude':
        case 'codex':
            return {
                fiveHourMaxPercent: null,
                weeklyMaxPercent: DEFAULT_WEEKLY_USAGE_GUARD_PERCENT,
            };
        case 'grok':
            return {
                fiveHourMaxPercent: null,
                weeklyMaxPercent: null,
            };
    }
}

export function defaultUsageGuardPercent(
    provider: AgentProvider,
    window: UsageGuardWindow,
): number | null {
    const defaults = defaultAgentUsageGuardSettings(provider);
    return window === 'session' ? defaults.fiveHourMaxPercent : defaults.weeklyMaxPercent;
}

export function usageGuardThresholdForWindow(
    settings: AgentUsageGuardSettings,
    window: UsageGuardWindow,
): number | null {
    return window === 'session' ? settings.fiveHourMaxPercent : settings.weeklyMaxPercent;
}

export function isCustomUsageGuardThreshold(
    provider: AgentProvider,
    window: UsageGuardWindow,
    thresholdPercent: number | undefined,
): boolean {
    return (
        thresholdPercent !== undefined &&
        thresholdPercent !== defaultUsageGuardPercent(provider, window)
    );
}

export function usageGuardReservePercent(thresholdPercent: number): number {
    return Math.max(0, 100 - thresholdPercent);
}

/**
 * Parses a user-entered usage guard percentage string. Empty/whitespace clears the limit (`null`); whole integers
 * within `[MIN_USAGE_GUARD_PERCENT, MAX_USAGE_GUARD_PERCENT]` return that integer; anything else fails.
 */
export function parseUsageGuardPercentInput(
    raw: string,
): { ok: true; value: number | null } | { ok: false } {
    const trimmed = raw.trim();
    if (trimmed === '') return { ok: true, value: null };
    if (!/^\d+$/u.test(trimmed)) return { ok: false };
    const parsed = Number(trimmed);
    if (
        !Number.isSafeInteger(parsed) ||
        parsed < MIN_USAGE_GUARD_PERCENT ||
        parsed > MAX_USAGE_GUARD_PERCENT
    )
        return { ok: false };
    return { ok: true, value: parsed };
}
