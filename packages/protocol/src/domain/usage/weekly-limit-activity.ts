import { z } from 'zod';

import { agentProviderIds } from '../../agent/agents.js';

/**
 * Shortest duration (in minutes) treated as a multi-day weekly window when a provider did not name a `scope` (excludes
 * 5-hour session windows).
 */
export const WEEKLY_LIMIT_MIN_MINUTES = 1_440;

/**
 * Longest duration (in minutes) treated as a weekly window when a provider did not name a `scope` (about 7.6 days,
 * covering rounded weekly windows while excluding monthly windows).
 */
export const WEEKLY_LIMIT_MAX_MINUTES = 11_000;

/**
 * One local calendar day's share of a weekly plan limit window. `usedPercent` may exceed 100 when a window resets
 * mid-day and usage accumulates before and after the reset.
 */
const weeklyLimitDaySchema = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    usedPercent: z.number().nonnegative().max(200),
});
export type WeeklyLimitDay = z.infer<typeof weeklyLimitDaySchema>;

/**
 * Trailing daily consumption percentages for one provider's weekly quota window (or one model quota group such as
 * Antigravity's `Gemini` or `Claude & GPT`), paired with the latest cursor snapshot so Clients can fold in live
 * `terminal.agentUsage` deltas without waiting for the next report refresh.
 */
export const weeklyLimitActivitySchema = z.object({
    provider: z.enum(agentProviderIds),
    group: z.string().min(1).max(80).optional(),
    windowMinutes: z.number().int().positive(),
    observedAt: z.number().int().nonnegative(),
    resetsAt: z.number().int().nonnegative().optional(),
    usedPercent: z.number().min(0).max(100),
    isEstimated: z.boolean().optional(),
    days: z.array(weeklyLimitDaySchema).max(14),
});
export type WeeklyLimitActivity = z.infer<typeof weeklyLimitActivitySchema>;

/**
 * Whether a plan limit window represents a weekly quota: trusts explicit `scope` when the provider supplied one, and
 * falls back to checking the window length against {@link WEEKLY_LIMIT_MIN_MINUTES} and {@link WEEKLY_LIMIT_MAX_MINUTES}
 * for unnamed windows (excluding 5-hour and monthly buckets).
 */
export function isWeeklyLimitWindow(window: {
    scope?: 'session' | 'weekly';
    windowMinutes: number;
}): boolean {
    if (window.scope !== undefined) return window.scope === 'weekly';
    return (
        window.windowMinutes >= WEEKLY_LIMIT_MIN_MINUTES &&
        window.windowMinutes <= WEEKLY_LIMIT_MAX_MINUTES
    );
}

/**
 * Even daily share of a multi-day quota window as a percentage (e.g. `100 / 7 ≈ 14.2857` for a 10,080-minute week).
 */
export function weeklyLimitDailyTargetPercent(windowMinutes: number): number {
    const days = windowMinutes / 1_440;
    return days > 0 ? 100 / days : 0;
}

/**
 * Formats a consumed share of a weekly quota window: `0%`, `<0.1%`, one decimal below 10%, whole percent at 10%+.
 */
export function formatWeeklyLimitPercent(percent: number): string {
    if (!Number.isFinite(percent) || percent <= 0) return '0%';
    if (percent < 0.1) return '<0.1%';
    if (percent < 10) return `${Number(percent.toFixed(1))}%`;
    return `${Math.round(percent)}%`;
}

/**
 * Formats a weekly window's daily average target (e.g. `14.3%` for 1/7, `20%` for 1/5).
 */
export function formatWeeklyDailyTargetPercent(percent: number): string {
    if (!Number.isFinite(percent) || percent <= 0) return '0%';
    return `${Number(percent.toFixed(1))}%`;
}
