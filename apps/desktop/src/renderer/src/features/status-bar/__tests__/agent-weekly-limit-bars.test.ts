import type { UsageLimit } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { translate } from '../../../i18n';
import {
    activeWeeklyLimitWindow,
    dailyWeeklyLimitRowLabel,
    dailyWeeklyLimitSeries,
    formatWeeklyTodayPercent,
} from '../agent-usage-label';

const NOW = Date.parse('2026-10-11T12:00:00.000Z');
const WEEK = 10_080;
const DAY = 86_400_000;

describe('weekly limit daily bars helpers', () => {
    it('selects the most constrained matching weekly window and skips expired/session windows', () => {
        const limit: UsageLimit = {
            provider: 'antigravity',
            observedAt: NOW,
            windows: [
                {
                    windowMinutes: 300,
                    usedPercent: 95,
                    resetsAt: NOW + DAY,
                    group: 'Gemini',
                    scope: 'session',
                },
                {
                    windowMinutes: WEEK,
                    usedPercent: 11,
                    resetsAt: NOW + 6 * DAY,
                    group: 'Gemini',
                    scope: 'weekly',
                },
                {
                    windowMinutes: WEEK,
                    usedPercent: 51,
                    resetsAt: NOW + 6 * DAY,
                    group: 'Claude & GPT',
                    scope: 'weekly',
                },
            ],
        };
        expect(activeWeeklyLimitWindow(limit, ['gemini-4-neon'], NOW)?.group).toBe('Gemini');
        expect(activeWeeklyLimitWindow(limit, ['claude-opus-5-5'], NOW)?.group).toBe(
            'Claude & GPT',
        );
        expect(activeWeeklyLimitWindow(limit, ['unknown-model'], NOW)?.group).toBe('Claude & GPT');
        expect(
            activeWeeklyLimitWindow(
                {
                    ...limit,
                    windows: [
                        {
                            windowMinutes: WEEK,
                            usedPercent: 80,
                            resetsAt: NOW - 1,
                            scope: 'weekly',
                        },
                    ],
                },
                [],
                NOW,
            ),
        ).toBeUndefined();
    });

    it('picks the right row label for scoped cost, ungrouped weekly, and grouped weekly windows', () => {
        expect(dailyWeeklyLimitRowLabel(undefined, 'caxri', translate)).toBe('Caxri, last 7 days');
        expect(dailyWeeklyLimitRowLabel(undefined, 'all', translate)).toBe('This Mac, last 7 days');
        expect(
            dailyWeeklyLimitRowLabel(
                { windowMinutes: WEEK, usedPercent: 10, scope: 'weekly' },
                'caxri',
                translate,
            ),
        ).toBe('Weekly limit, last 7 days');
        expect(
            dailyWeeklyLimitRowLabel(
                { windowMinutes: WEEK, usedPercent: 10, scope: 'weekly', group: 'Gemini' },
                'all',
                translate,
            ),
        ).toBe('Gemini weekly, last 7 days');
    });

    it('keeps one decimal when today usage is close to the daily target', () => {
        expect(formatWeeklyTodayPercent(14.34, 100 / 7)).toBe('14.3%');
        expect(formatWeeklyTodayPercent(14.6, 100 / 7)).toBe('14.6%');
        expect(formatWeeklyTodayPercent(22.4, 100 / 7)).toBe('22%');
        expect(formatWeeklyTodayPercent(8.34, 100 / 7)).toBe('8.3%');
    });

    it('merges live deltas, handles window rollovers, ignores account switches, and avoids cold-start spikes', () => {
        const baseWindow = {
            windowMinutes: WEEK,
            usedPercent: 16,
            resetsAt: NOW + 5 * DAY,
            scope: 'weekly' as const,
        };
        const series = [
            {
                provider: 'codex' as const,
                windowMinutes: WEEK,
                observedAt: NOW - 60_000,
                resetsAt: NOW + 5 * DAY,
                usedPercent: 10,
                days: [
                    { date: '2026-03-01', usedPercent: 4 },
                    { date: '2026-03-02', usedPercent: 6 },
                ],
            },
        ];
        // Same window: +6% live delta lands on today.
        const sameWindow = dailyWeeklyLimitSeries({
            weeklyLimitActivity: series,
            provider: 'codex',
            window: baseWindow,
            today: '2026-03-02',
            now: NOW,
        });
        expect(sameWindow.isEstimated).toBe(false);
        expect(sameWindow.days.at(-1)).toEqual({ date: '2026-03-02', usedPercent: 12 });

        // Server-estimated series preserves isEstimated.
        expect(
            dailyWeeklyLimitSeries({
                weeklyLimitActivity: [{ ...series[0], isEstimated: true }],
                provider: 'codex',
                window: baseWindow,
                today: '2026-03-02',
                now: NOW,
            }).isEstimated,
        ).toBe(true);

        // Newer window (reset moved forward >1h): full new usedPercent adds to today.
        expect(
            dailyWeeklyLimitSeries({
                weeklyLimitActivity: series,
                provider: 'codex',
                window: { ...baseWindow, usedPercent: 5, resetsAt: NOW + 12 * DAY },
                today: '2026-03-02',
                now: NOW,
            }).days.at(-1),
        ).toEqual({ date: '2026-03-02', usedPercent: 11 });

        // Earlier reset (account switch): no bogus delta added.
        expect(
            dailyWeeklyLimitSeries({
                weeklyLimitActivity: series,
                provider: 'codex',
                window: { ...baseWindow, usedPercent: 50, resetsAt: NOW + 2 * DAY },
                today: '2026-03-02',
                now: NOW,
            }).days.at(-1),
        ).toEqual({ date: '2026-03-02', usedPercent: 6 });

        // Cold start without stored series: spreads 20% evenly across 2 elapsed days and marks estimated.
        const cold = dailyWeeklyLimitSeries({
            weeklyLimitActivity: undefined,
            provider: 'codex',
            window: { ...baseWindow, usedPercent: 20 },
            today: '2026-03-02',
            now: NOW,
        });
        expect(cold.isEstimated).toBe(true);
        expect(cold.days.slice(-3)).toEqual([
            { date: '2026-02-28', usedPercent: 0 },
            { date: '2026-03-01', usedPercent: 10 },
            { date: '2026-03-02', usedPercent: 10 },
        ]);

        // Missing resetsAt without stored series spreads across the full window instead of spiking today.
        const noReset = dailyWeeklyLimitSeries({
            weeklyLimitActivity: undefined,
            provider: 'codex',
            window: { windowMinutes: WEEK, usedPercent: 35, scope: 'weekly' },
            today: '2026-03-02',
            now: NOW,
        });
        expect(noReset.isEstimated).toBe(true);
        expect(noReset.days).toHaveLength(7);
        expect(noReset.days.every((day) => day.usedPercent === 5)).toBe(true);
    });
});
