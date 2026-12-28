import { describe, expect, it, vi } from 'vitest';

import type { AntigravityUsageAnswer } from '../../../../agents';
import {
    ANTIGRAVITY_PLAN_LIMITS_REFRESH_MS,
    ANTIGRAVITY_PLAN_LIMITS_RETRY_MS,
    antigravityFallbackModel,
    antigravityGuardFallbackModel,
    AntigravityPlanLimits,
    antigravityUsageLimit,
} from '../plan-limits';

const reading = (usedPercent: number) => ({
    observedAt: 1,
    windows: [{ windowMinutes: 300, usedPercent, scope: 'session' as const, group: 'Gemini' }],
});

describe('AntigravityPlanLimits', () => {
    it('reuses a reading within the refresh window and reads again when asked fresh', async () => {
        let time = 0;
        const run = vi.fn((): Promise<AntigravityUsageAnswer> =>
            Promise.resolve({ status: 'signedIn', limit: reading(10) }),
        );
        const limits = new AntigravityPlanLimits(run, () => time);
        await expect(limits.read()).resolves.toEqual(reading(10));
        time = ANTIGRAVITY_PLAN_LIMITS_REFRESH_MS - 1;
        await limits.read();
        expect(run).toHaveBeenCalledTimes(1);
        await limits.read(true);
        expect(run).toHaveBeenCalledTimes(2);
    });

    it('runs one command at a time and drops the reading on sign-out', async () => {
        let answer: AntigravityUsageAnswer = { status: 'signedIn', limit: reading(20) };
        const run = vi.fn(() => Promise.resolve(answer));
        const limits = new AntigravityPlanLimits(run, () => 0);
        await Promise.all([limits.read(true), limits.read(true)]);
        expect(run).toHaveBeenCalledTimes(1);
        answer = { status: 'signedOut' };
        await expect(limits.read(true)).resolves.toBeUndefined();
    });

    it('keeps the last good reading through a failed read and retries it soon', async () => {
        let time = 0;
        let answer: AntigravityUsageAnswer = { status: 'signedIn', limit: reading(20) };
        const run = vi.fn(() => Promise.resolve(answer));
        const limits = new AntigravityPlanLimits(run, () => time);
        await limits.read();
        answer = { status: 'unknown' };
        await expect(limits.read(true)).resolves.toEqual(reading(20));
        time = ANTIGRAVITY_PLAN_LIMITS_RETRY_MS - 1;
        await limits.read();
        expect(run).toHaveBeenCalledTimes(2);
        time = ANTIGRAVITY_PLAN_LIMITS_RETRY_MS;
        await limits.read();
        expect(run).toHaveBeenCalledTimes(3);
    });
});

describe('antigravityUsageLimit', () => {
    const now = 1_000;
    const limit = {
        observedAt: now,
        windows: [
            {
                windowMinutes: 300,
                usedPercent: 100,
                resetsAt: now + 10,
                scope: 'session' as const,
                group: 'Gemini',
            },
            {
                windowMinutes: 10_080,
                usedPercent: 100,
                resetsAt: now + 99,
                scope: 'weekly' as const,
                group: 'Claude & GPT',
            },
        ],
    };

    it("names the used-up window of the conversation model's group", () => {
        expect(antigravityUsageLimit(limit, 'gemini-3.8-flash')).toEqual({
            window: 'session',
            group: 'Gemini',
            resetsAt: now + 10,
        });
        expect(antigravityUsageLimit(limit, 'claude-sonnet-4-6')).toEqual({
            window: 'weekly',
            group: 'Claude & GPT',
            resetsAt: now + 99,
        });
    });

    it('falls back to any used-up window, and to unknown without one', () => {
        expect(antigravityUsageLimit(limit, 'other-model')).toEqual({
            window: 'weekly',
            group: 'Claude & GPT',
            resetsAt: now + 99,
        });
        expect(antigravityUsageLimit(undefined, 'gemini-3.8-flash')).toEqual({
            window: 'unknown',
        });
    });
});

describe('antigravityFallbackModel (issue #4339)', () => {
    const model = (id: string, displayName: string) => ({ id, displayName, efforts: [] });
    const MODELS = [
        model('gemini-4-neon', 'Gemini 4 Neon'),
        model('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
        model('claude-opus-5-5', 'Claude Opus 5.5'),
    ];
    const windows = (gemini: number, claude: number) => ({
        windows: [
            { windowMinutes: 300, usedPercent: gemini, scope: 'session' as const, group: 'Gemini' },
            {
                windowMinutes: 300,
                usedPercent: claude,
                scope: 'session' as const,
                group: 'Claude & GPT',
            },
        ],
    });

    it('prefers Claude Opus from the other group while that group has room', () => {
        expect(antigravityFallbackModel(windows(100, 30), 'gemini-4-neon', MODELS)).toEqual({
            model: 'claude-opus-5-5',
            displayName: 'Claude Opus 5.5',
        });
    });

    it('offers the other group back when the Claude group ran out', () => {
        expect(antigravityFallbackModel(windows(10, 100), 'claude-opus-5-5', MODELS)).toEqual({
            model: 'gemini-4-neon',
            displayName: 'Gemini 4 Neon',
        });
    });

    it('offers nothing when the other group is at its guard or no group is named', () => {
        expect(antigravityFallbackModel(windows(100, 97), 'gemini-4-neon', MODELS)).toBeUndefined();
        expect(
            antigravityFallbackModel(
                { windows: [{ windowMinutes: 300, usedPercent: 100 }] },
                'gemini-4-neon',
                MODELS,
            ),
        ).toBeUndefined();
    });
});

describe('antigravityGuardFallbackModel (issue #4339)', () => {
    it('offers a model outside the guarded group before any reading, Opus first', () => {
        const models = [
            { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon', efforts: [] },
            { id: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', efforts: [] },
            { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', efforts: [] },
        ];
        expect(antigravityGuardFallbackModel('Gemini', 'gemini-4-neon', models)).toEqual({
            model: 'claude-opus-5-5',
            displayName: 'Claude Opus 5.5',
        });
        expect(
            antigravityGuardFallbackModel('Gemini', 'gemini-4-neon', models.slice(0, 1)),
        ).toBeUndefined();
    });
});
