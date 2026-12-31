import { describe, expect, it } from 'vitest';

import type { UsageLimit } from '../usage-contract.js';
import {
    agentUsageCostLabel,
    currentLimitWindows,
    formatCreditsBalance,
    formatPercent,
    formatPlanName,
    formatTokens,
    formatUsd,
    isPlanPaceDismissed,
    isResetCreditRedeemable,
    limitPaceShortfall,
    localDateWeekday,
    orderLimitWindowsForDisplay,
    remainingLimitPercent,
    shiftLocalDate,
    tokenCountParts,
    windowEvenPacePercent,
    windowPaceShortfall,
} from '../usage-format.js';

describe('formatPlanName', () => {
    it('names Claude plans with the Max multiplier from the rate-limit tier', () => {
        expect(formatPlanName('claude', 'max', 'default_claude_max_20x')).toBe('Claude Max 20x');
        expect(formatPlanName('claude', 'max', 'default_claude_max_5x')).toBe('Claude Max 5x');
        expect(formatPlanName('claude', 'max')).toBe('Claude Max');
        expect(formatPlanName('claude', 'pro', 'default_claude_ai')).toBe('Claude Pro');
    });

    it('names Codex plans as ChatGPT plans', () => {
        expect(formatPlanName('codex', 'plus')).toBe('ChatGPT Plus');
        expect(formatPlanName('codex', 'pro')).toBe('ChatGPT Pro');
    });

    it('returns undefined without a plan', () => {
        expect(formatPlanName('claude', undefined, 'default_claude_max_5x')).toBeUndefined();
    });
});

describe('usage formatters', () => {
    it('formats dollars by magnitude', () => {
        expect(formatUsd(0)).toBe('$0');
        expect(formatUsd(0.001)).toBe('<$0.01');
        expect(formatUsd(12.345)).toBe('$12.35');
        expect(formatUsd(999.996)).toBe('$1,000');
        expect(formatUsd(12_345.4)).toBe('$12,345');
        expect(formatUsd(1_234_567)).toBe('$1,235k');
    });

    it('formats token counts without rolling over to `1000k`', () => {
        expect(formatTokens(999)).toBe('999');
        expect(formatTokens(999_999)).toBe('1M');
        expect(formatTokens(1_250_000)).toBe('1.3M');
    });

    it('splits a token count into the figure and suffix that format it', () => {
        expect(tokenCountParts(900.4)).toEqual({ value: 900, suffix: '' });
        expect(tokenCountParts(38_940)).toEqual({ value: 38.9, suffix: 'k' });
        expect(tokenCountParts(389_000)).toEqual({ value: 389, suffix: 'k' });
        expect(tokenCountParts(999_999)).toEqual({ value: 1, suffix: 'M' });
    });

    it('formats ratios', () => {
        expect(formatPercent(0.0004)).toBe('<0.1%');
        expect(formatPercent(0.054)).toBe('5.4%');
        expect(formatPercent(0.5)).toBe('50%');
    });
});

describe('local date arithmetic', () => {
    it('shifts across month, year, and daylight-saving boundaries', () => {
        expect(shiftLocalDate('2026-03-31', 1)).toBe('2026-04-01');
        expect(shiftLocalDate('2026-01-01', -1)).toBe('2025-12-31');
        expect(shiftLocalDate('2026-03-07', 2)).toBe('2026-03-09');
        expect(localDateWeekday('2026-03-08')).toBe(0);
    });
});

describe('rate-limit windows', () => {
    const NOW = Date.parse('2026-10-11T12:00:00.000Z');

    it('keeps a window without a reset time, drops a reset one, and orders shortest first', () => {
        const windows = currentLimitWindows(
            {
                provider: 'codex',
                observedAt: NOW,
                windows: [
                    { windowMinutes: 10_080, usedPercent: 1 },
                    { windowMinutes: 300, usedPercent: 2, resetsAt: NOW + 1 },
                    { windowMinutes: 60, usedPercent: 3, resetsAt: NOW },
                ],
            },
            NOW,
        );
        expect(windows.map((window) => window.windowMinutes)).toEqual([300, 10_080]);
        expect(currentLimitWindows(null, NOW)).toEqual([]);
    });

    it('states the share left, rounded and clamped', () => {
        expect(remainingLimitPercent(8)).toBe(92);
        expect(remainingLimitPercent(61.6)).toBe(38);
        expect(remainingLimitPercent(104)).toBe(0);
    });

    it('clusters grouped windows by model group with longer windows first and leaves ungrouped windows untouched', () => {
        const grouped = [
            { group: 'Gemini', windowMinutes: 300 },
            { group: 'Claude & GPT', windowMinutes: 300 },
            { group: 'Gemini', windowMinutes: 10_080 },
            { group: 'Claude & GPT', windowMinutes: 10_080 },
        ];
        expect(
            orderLimitWindowsForDisplay(grouped).map(
                (window) => `${window.group}:${window.windowMinutes}`,
            ),
        ).toEqual(['Gemini:10080', 'Gemini:300', 'Claude & GPT:10080', 'Claude & GPT:300']);

        const ungrouped = [{ windowMinutes: 300 }, { windowMinutes: 10_080 }];
        expect(orderLimitWindowsForDisplay(ungrouped)).toEqual(ungrouped);
    });
});

describe('limitPaceShortfall', () => {
    const NOW = Date.parse('2026-10-19T12:00:00.000Z');
    const DAY = 86_400_000;
    const weekly = (usedPercent: number, daysLeft: number) => ({
        provider: 'claude' as const,
        observedAt: NOW,
        windows: [
            { windowMinutes: 300, usedPercent: 99, resetsAt: NOW + 3_600_000 },
            { windowMinutes: 10_080, usedPercent, resetsAt: NOW + daysLeft * DAY },
        ],
    });

    it('reports a weekly window whose pace so far would run it out before it resets', () => {
        // 60% used in 2 of 7 days projects 210%: 31pp ahead of even pace, runs out in 1d 8h (3d 16h early).
        const expectedTimeToExhaustMs = Math.round((40 / 60) * 2 * DAY);
        expect(limitPaceShortfall(weekly(60, 5), NOW)).toEqual({
            window: { windowMinutes: 10_080, usedPercent: 60, resetsAt: NOW + 5 * DAY },
            evenPacePercent: 71,
            aheadPercent: 31,
            timeToExhaustMs: expectedTimeToExhaustMs,
            exhaustsAt: NOW + expectedTimeToExhaustMs,
            earlyByMs: 5 * DAY - expectedTimeToExhaustMs,
        });
    });

    it('computes imminent exhaustion and zero remaining time when already spent', () => {
        const hour = 3_600_000;
        // 98% used with 45h (1d 21h) left of 168h -> ~73% elapsed, ~25pp ahead, runs out in ~2h 31m (~1d 18h early).
        const imminent = windowPaceShortfall(
            { windowMinutes: 10_080, usedPercent: 98, resetsAt: NOW + 45 * hour },
            NOW,
        );
        expect(imminent?.evenPacePercent).toBe(27);
        expect(imminent?.aheadPercent).toBe(25);
        expect(imminent?.timeToExhaustMs).toBe(Math.round((2 / 98) * 123 * hour));
        expect(imminent?.earlyByMs).toBe(45 * hour - (imminent?.timeToExhaustMs ?? 0));

        // 100% used with 2 days left -> already exhausted (`timeToExhaustMs === 0`).
        const spent = windowPaceShortfall(
            { windowMinutes: 10_080, usedPercent: 100, resetsAt: NOW + 2 * DAY },
            NOW,
        );
        expect(spent?.timeToExhaustMs).toBe(0);
        expect(spent?.exhaustsAt).toBe(NOW);
        expect(spent?.earlyByMs).toBe(2 * DAY);
    });

    it('computes even-pace remaining percent for active multi-day windows regardless of pace', () => {
        expect(windowEvenPacePercent({ windowMinutes: 10_080, resetsAt: NOW + 5 * DAY }, NOW)).toBe(
            71,
        );
        expect(
            windowEvenPacePercent({ windowMinutes: 10_080, resetsAt: NOW + 6.5 * DAY }, NOW),
        ).toBe(93);
        expect(windowEvenPacePercent({ windowMinutes: 300, resetsAt: NOW + 3_600_000 }, NOW)).toBe(
            undefined,
        );
        expect(windowEvenPacePercent({ windowMinutes: 10_080, resetsAt: NOW }, NOW)).toBe(
            undefined,
        );
        expect(windowEvenPacePercent({ windowMinutes: 10_080 }, NOW)).toBe(undefined);
    });

    it('stays quiet on first-workday bursts, on course, for short windows, and without a reset time', () => {
        // 14% used after 12 hours of 7 days: less than a tenth of the window has elapsed, too early to project.
        expect(limitPaceShortfall(weekly(14, 6.5), NOW)).toBeUndefined();
        // 20% used in 2 of 7 days projects 70%: the week lasts.
        expect(limitPaceShortfall(weekly(20, 5), NOW)).toBeUndefined();
        // 28% used in 2 of 7 days projects exactly 98%, still short of the limit.
        expect(limitPaceShortfall(weekly(28, 5), NOW)).toBeUndefined();
        expect(
            limitPaceShortfall(
                {
                    provider: 'codex',
                    observedAt: NOW,
                    windows: [{ windowMinutes: 10_080, usedPercent: 90 }],
                },
                NOW,
            ),
        ).toBeUndefined();
        expect(limitPaceShortfall(null, NOW)).toBeUndefined();
    });

    it('starts projecting once a tenth of the window has elapsed', () => {
        // 0.8 of 7 days elapsed is past 10%: 14% used projects about 123%.
        expect(limitPaceShortfall(weekly(14, 6.2), NOW)?.window.usedPercent).toBe(14);
    });
});

describe('isPlanPaceDismissed', () => {
    it('holds a dismissal until the next local midnight', () => {
        const evening = new Date(2026, 9, 27, 23, 0).getTime();
        const limit = { paceDismissedAt: evening };
        expect(isPlanPaceDismissed(limit, evening + 30 * 60_000)).toBe(true);
        expect(isPlanPaceDismissed(limit, new Date(2026, 9, 28, 0, 1).getTime())).toBe(false);
    });

    it('treats a dismissal from before today as stale and a missing one as not dismissed', () => {
        const now = new Date(2026, 9, 28, 9, 0).getTime();
        expect(
            isPlanPaceDismissed({ paceDismissedAt: new Date(2026, 9, 27, 12, 0).getTime() }, now),
        ).toBe(false);
        expect(
            isPlanPaceDismissed({ paceDismissedAt: new Date(2026, 9, 28, 0, 0).getTime() }, now),
        ).toBe(true);
        expect(isPlanPaceDismissed({}, now)).toBe(false);
        expect(isPlanPaceDismissed(undefined, now)).toBe(false);
    });
});

describe('agentUsageCostLabel', () => {
    it('shows the priced cost without a >= prefix when some models are unpriced, and omits an all-unpriced one', () => {
        const priced = { costUsd: 3.4, models: ['gpt-5.5'], unpricedModels: [] };
        expect(agentUsageCostLabel(priced)).toBe('$3.40');
        expect(
            agentUsageCostLabel({
                ...priced,
                models: ['gpt-5.5', 'mystery'],
                unpricedModels: ['mystery'],
            }),
        ).toBe('$3.40');
        expect(agentUsageCostLabel({ ...priced, unpricedModels: ['gpt-5.5'] })).toBeUndefined();
    });
});

describe('formatCreditsBalance', () => {
    it('shows money in its currency and a credit count whole', () => {
        expect(formatCreditsBalance({ unlimited: false, balance: 37.4, currency: 'USD' })).toBe(
            '$37.40',
        );
        expect(formatCreditsBalance({ unlimited: false, balance: 12.4, currency: 'EUR' })).toBe(
            '12.40 EUR',
        );
        expect(formatCreditsBalance({ unlimited: false, balance: 1250.4 })).toBe('1,250');
        expect(formatCreditsBalance({ unlimited: true })).toBeUndefined();
    });
});

describe('isResetCreditRedeemable', () => {
    const NOW = 1_800_000_000_000;
    const limit = (usedPercent: number, extra: Partial<UsageLimit> = {}): UsageLimit => ({
        provider: 'codex',
        observedAt: NOW,
        windows: [{ windowMinutes: 300, usedPercent, resetsAt: NOW + 60_000 }],
        resetCredits: { availableCount: 1 },
        ...extra,
    });

    it('needs a credit and a current window with 10% or less left', () => {
        expect(isResetCreditRedeemable(limit(90), NOW)).toBe(true);
        expect(isResetCreditRedeemable(limit(89), NOW)).toBe(false);
        expect(isResetCreditRedeemable(limit(100, { resetCredits: undefined }), NOW)).toBe(false);
        expect(
            isResetCreditRedeemable(limit(100, { resetCredits: { availableCount: 0 } }), NOW),
        ).toBe(false);
    });

    it('ignores a window that already reset and a provider without banked resets', () => {
        expect(isResetCreditRedeemable(limit(100), NOW + 120_000)).toBe(false);
        expect(isResetCreditRedeemable(limit(100, { provider: 'claude' }), NOW)).toBe(false);
        expect(isResetCreditRedeemable(undefined, NOW)).toBe(false);
    });
});
