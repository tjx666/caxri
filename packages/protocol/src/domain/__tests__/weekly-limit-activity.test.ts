import { describe, expect, it } from 'vitest';

import {
    formatWeeklyDailyTargetPercent,
    formatWeeklyLimitPercent,
    isWeeklyLimitWindow,
    WEEKLY_LIMIT_MAX_MINUTES,
    WEEKLY_LIMIT_MIN_MINUTES,
    weeklyLimitActivitySchema,
    weeklyLimitDailyTargetPercent,
} from '../usage/weekly-limit-activity.js';

describe('weekly-limit-activity', () => {
    describe('isWeeklyLimitWindow', () => {
        it('trusts explicit scope when present', () => {
            expect(isWeeklyLimitWindow({ scope: 'weekly', windowMinutes: 10_080 })).toBe(true);
            expect(isWeeklyLimitWindow({ scope: 'weekly', windowMinutes: 300 })).toBe(true);
            expect(isWeeklyLimitWindow({ scope: 'session', windowMinutes: 300 })).toBe(false);
            expect(isWeeklyLimitWindow({ scope: 'session', windowMinutes: 10_080 })).toBe(false);
        });

        it('matches unnamed windows between 1 day and ~7.6 days only', () => {
            expect(isWeeklyLimitWindow({ windowMinutes: 300 })).toBe(false);
            expect(isWeeklyLimitWindow({ windowMinutes: WEEKLY_LIMIT_MIN_MINUTES - 1 })).toBe(
                false,
            );
            expect(isWeeklyLimitWindow({ windowMinutes: WEEKLY_LIMIT_MIN_MINUTES })).toBe(true);
            expect(isWeeklyLimitWindow({ windowMinutes: 10_080 })).toBe(true);
            expect(isWeeklyLimitWindow({ windowMinutes: WEEKLY_LIMIT_MAX_MINUTES })).toBe(true);
            expect(isWeeklyLimitWindow({ windowMinutes: WEEKLY_LIMIT_MAX_MINUTES + 1 })).toBe(
                false,
            );
            expect(isWeeklyLimitWindow({ windowMinutes: 43_200 })).toBe(false);
        });
    });

    it('computes daily target percentage from windowMinutes', () => {
        expect(weeklyLimitDailyTargetPercent(10_080)).toBeCloseTo(100 / 7, 6);
        expect(weeklyLimitDailyTargetPercent(7_200)).toBe(20);
        expect(weeklyLimitDailyTargetPercent(0)).toBe(0);
    });

    it('formats consumed and target percentages cleanly', () => {
        expect(formatWeeklyLimitPercent(0)).toBe('0%');
        expect(formatWeeklyLimitPercent(-2)).toBe('0%');
        expect(formatWeeklyLimitPercent(NaN)).toBe('0%');
        expect(formatWeeklyLimitPercent(0.04)).toBe('<0.1%');
        expect(formatWeeklyLimitPercent(0.1)).toBe('0.1%');
        expect(formatWeeklyLimitPercent(8.34)).toBe('8.3%');
        expect(formatWeeklyLimitPercent(9)).toBe('9%');
        expect(formatWeeklyLimitPercent(10)).toBe('10%');
        expect(formatWeeklyLimitPercent(14.6)).toBe('15%');

        expect(formatWeeklyDailyTargetPercent(0)).toBe('0%');
        expect(formatWeeklyDailyTargetPercent(NaN)).toBe('0%');
        expect(formatWeeklyDailyTargetPercent(100 / 7)).toBe('14.3%');
        expect(formatWeeklyDailyTargetPercent(20)).toBe('20%');
    });

    it('validates weeklyLimitActivitySchema including mid-day reset days over 100%', () => {
        const parsed = weeklyLimitActivitySchema.parse({
            provider: 'antigravity',
            group: 'Gemini',
            windowMinutes: 10_080,
            observedAt: 1_700_000_000_000,
            resetsAt: 1_700_500_000_000,
            usedPercent: 18.5,
            days: [
                { date: '2026-12-22', usedPercent: 120.5 },
                { date: '2026-12-23', usedPercent: 18.5 },
            ],
        });
        expect(parsed.days).toHaveLength(2);
        expect(parsed.isEstimated).toBeUndefined();
        expect(
            weeklyLimitActivitySchema.parse({
                provider: 'codex',
                windowMinutes: 10_080,
                observedAt: 1_700_000_000_000,
                usedPercent: 10,
                isEstimated: true,
                days: [{ date: '2026-12-23', usedPercent: 10 }],
            }).isEstimated,
        ).toBe(true);
        expect(() =>
            weeklyLimitActivitySchema.parse({
                provider: 'codex',
                windowMinutes: 10_080,
                observedAt: 1_700_000_000_000,
                usedPercent: 10,
                days: [{ date: '2026-12-23', usedPercent: 201 }],
            }),
        ).toThrow();
    });
});
