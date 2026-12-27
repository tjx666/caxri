import { describe, expect, it, vi } from 'vitest';

import type { AppStateValue, CaxriDatabase } from '../../../db';
import type { ModelPrice } from '../../pricing';
import type { UsageRecord } from '../../record';
import { USAGE_RECORD_VERSION } from '../../record';
import { WeeklyLimitHistory } from '../store';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const WEEK_MINUTES = 10_080;

function makeDatabase(initial?: unknown) {
    let stored: unknown = initial;
    const setAppState = vi.fn(
        (_key: 'weeklyLimitHistory', value: AppStateValue<'weeklyLimitHistory'>) => {
            stored = value;
        },
    );
    const database = {
        getAppState: () => stored,
        setAppState,
    } as unknown as Partial<Pick<CaxriDatabase, 'getAppState' | 'setAppState'>>;
    return {
        database,
        getStored: () => stored as AppStateValue<'weeklyLimitHistory'> | undefined,
        setAppState,
    };
}

function makeRecord(
    model: string,
    buckets: Array<{ iso: string; input: number; output: number }>,
): UsageRecord {
    return {
        version: USAGE_RECORD_VERSION,
        models: [model],
        tokens: buckets.map((bucket) => [
            Math.floor(Date.parse(bucket.iso) / HOUR_MS) * 3_600,
            0,
            bucket.input,
            bucket.output,
            0,
            0,
            0,
            0,
            0,
        ]),
        activity: [],
        pullRequests: [],
    };
}

const PRICED: ModelPrice = [1e-6, 5e-6, null, null, null];

describe('WeeklyLimitHistory', () => {
    it('allocates cold-start span by costUsd when all hours are priced', () => {
        const now = Date.parse('2026-12-23T12:00:00Z');
        const resetsAt = Date.parse('2026-12-28T12:00:00Z'); // 2 days elapsed
        const { database } = makeDatabase();
        const history = new WeeklyLimitHistory(database, () => now);
        history.observe({
            provider: 'codex',
            observedAt: now,
            windows: [{ windowMinutes: WEEK_MINUTES, usedPercent: 30, resetsAt, scope: 'weekly' }],
        });
        const record = makeRecord('gpt-5', [
            { iso: '2026-12-22T10:00:00Z', input: 1000, output: 100 }, // cost 1500
            { iso: '2026-12-23T09:00:00Z', input: 3000, output: 300 }, // cost 4500 (3x)
        ]);
        const activity = history.buildActivity({
            today: '2026-12-23',
            timeZone: 'UTC',
            provider: 'codex',
            entries: [{ provider: 'codex', record }],
            priceOf: () => PRICED,
        });
        expect(activity[0]?.isEstimated).toBe(true);
        expect(activity[0]?.days).toEqual([
            { date: '2026-12-22', usedPercent: 7.5 },
            { date: '2026-12-23', usedPercent: 22.5 },
        ]);
    });

    it('falls back to token weights for unpriced models like gemini-4-neon', () => {
        const now = Date.parse('2026-12-23T12:00:00Z');
        const resetsAt = Date.parse('2026-12-28T12:00:00Z');
        const { database } = makeDatabase();
        const history = new WeeklyLimitHistory(database, () => now);
        history.observe({
            provider: 'antigravity',
            observedAt: now,
            windows: [
                {
                    windowMinutes: WEEK_MINUTES,
                    usedPercent: 20,
                    resetsAt,
                    scope: 'weekly',
                    group: 'Gemini',
                },
            ],
        });
        const geminiRecord = makeRecord('gemini-4-neon', [
            { iso: '2026-12-22T10:00:00Z', input: 100, output: 0 },
            { iso: '2026-12-23T10:00:00Z', input: 300, output: 0 },
        ]);
        const claudeRecord = makeRecord('claude-opus-5-5', [
            { iso: '2026-12-22T10:00:00Z', input: 9_999, output: 0 },
        ]);
        const activity = history.buildActivity({
            today: '2026-12-23',
            timeZone: 'UTC',
            provider: 'antigravity',
            entries: [
                { provider: 'antigravity', record: geminiRecord },
                { provider: 'antigravity', record: claudeRecord },
            ],
            priceOf: (model) => (model.startsWith('claude') ? PRICED : undefined),
        });
        expect(activity[0]?.group).toBe('Gemini');
        expect(activity[0]?.days).toEqual([
            { date: '2026-12-22', usedPercent: 5 },
            { date: '2026-12-23', usedPercent: 15 },
        ]);
    });

    it('falls back to uniform hourly split when no transcripts exist', () => {
        const now = Date.parse('2026-12-23T01:00:00Z');
        const resetsAt = now + 7 * DAY_MS - 3 * HOUR_MS; // 4 hours spanned across 2026-12-22 22:00..2026-12-23 01:00
        const { database } = makeDatabase();
        const history = new WeeklyLimitHistory(database, () => now);
        history.observe({
            provider: 'codex',
            observedAt: now,
            windows: [{ windowMinutes: WEEK_MINUTES, usedPercent: 20, resetsAt, scope: 'weekly' }],
        });
        const activity = history.buildActivity({
            today: '2026-12-23',
            timeZone: 'UTC',
            entries: [],
            priceOf: () => {},
        });
        // Hours: 22:00, 23:00 (22nd), 00:00, 01:00 (23rd) -> 10% each.
        expect(activity[0]?.days).toEqual([
            { date: '2026-12-22', usedPercent: 10 },
            { date: '2026-12-23', usedPercent: 10 },
        ]);
    });

    it('coalesces single-hour deltas, suppresses <2% drops, and advances cursor once per idle hour', () => {
        const t0 = Date.parse('2026-12-23T10:05:00Z');
        const resetsAt = t0 + 7 * DAY_MS;
        const { database, getStored, setAppState } = makeDatabase();
        const history = new WeeklyLimitHistory(database, () => t0);
        const obs = (at: number, usedPercent: number) =>
            history.observe({
                provider: 'codex',
                observedAt: at,
                windows: [{ windowMinutes: WEEK_MINUTES, usedPercent, resetsAt, scope: 'weekly' }],
            });

        obs(t0, 0);
        obs(t0 + 60_000, 4);
        obs(t0 + 120_000, 9);
        expect(getStored()?.[0]?.deltas).toHaveLength(1);
        expect(getStored()?.[0]?.deltas[0]?.[2]).toBe(9);

        // Sub-2% jitter drop in the same hour is suppressed and does not write.
        setAppState.mockClear();
        obs(t0 + 180_000, 7.5);
        expect(setAppState).not.toHaveBeenCalled();
        expect(getStored()?.[0]?.usedPercent).toBe(9);

        // Next hour with unchanged value advances the cursor once.
        obs(t0 + HOUR_MS, 9);
        expect(setAppState).toHaveBeenCalledTimes(1);
        expect(getStored()?.[0]?.observedAt).toBe(t0 + HOUR_MS);

        // >=2% drop corrects the high-water mark downward.
        obs(t0 + HOUR_MS + 60_000, 6);
        expect(getStored()?.[0]?.usedPercent).toBe(6);
    });

    it('sums pre-reset and post-reset deltas on the same day and ignores earlier account switches', () => {
        const t0 = Date.parse('2026-12-23T08:00:00Z');
        const r1 = Date.parse('2026-12-23T12:00:00Z');
        const r2 = r1 + 7 * DAY_MS;
        const rEarlier = Date.parse('2026-12-25T12:00:00Z');
        const { database } = makeDatabase();
        const history = new WeeklyLimitHistory(database, () => t0);

        // Start at 95% before reset, add 4% in same window -> 99% today.
        history.observe({
            provider: 'codex',
            observedAt: t0,
            windows: [
                { windowMinutes: WEEK_MINUTES, usedPercent: 95, resetsAt: r1, scope: 'weekly' },
            ],
        });
        history.observe({
            provider: 'codex',
            observedAt: t0 + HOUR_MS,
            windows: [
                { windowMinutes: WEEK_MINUTES, usedPercent: 99, resetsAt: r1, scope: 'weekly' },
            ],
        });
        // Window rolls over to r2 and spends 12%.
        history.observe({
            provider: 'codex',
            observedAt: r1 + 30 * 60_000,
            windows: [
                { windowMinutes: WEEK_MINUTES, usedPercent: 12, resetsAt: r2, scope: 'weekly' },
            ],
        });
        // Earlier reset means account switch: no delta added.
        history.observe({
            provider: 'codex',
            observedAt: r1 + 60 * 60_000,
            windows: [
                {
                    windowMinutes: WEEK_MINUTES,
                    usedPercent: 40,
                    resetsAt: rEarlier,
                    scope: 'weekly',
                },
            ],
        });

        const activity = history.buildActivity({
            today: '2026-12-23',
            timeZone: 'UTC',
            entries: [],
            priceOf: () => {},
        });
        // 4% delta + 12% post-reset = 16% on 2026-12-23 (initial 95% spanned prior 7 days uniformly).
        const todayEntry = activity[0]?.days.find((day) => day.date === '2026-12-23');
        expect(todayEntry?.usedPercent).toBeGreaterThan(16);
        expect(todayEntry?.usedPercent).toBeLessThan(25);
        expect(activity[0]?.usedPercent).toBe(40);
        expect(activity[0]?.resetsAt).toBe(rEarlier);
    });

    it('isolates Antigravity quota groups, respects client timezone, prunes >14d, and recovers corrupt state', () => {
        const now = Date.parse('2026-12-23T17:00:00Z'); // 2026-12-24 01:00 in Asia/Shanghai
        const resetsAt = now + 7 * DAY_MS;
        const { database, getStored } = makeDatabase('corrupt-payload');
        const history = new WeeklyLimitHistory(database, () => now);
        history.observe({
            provider: 'antigravity',
            observedAt: now - 16 * DAY_MS,
            windows: [
                {
                    windowMinutes: WEEK_MINUTES,
                    usedPercent: 50,
                    resetsAt: now - 9 * DAY_MS,
                    scope: 'weekly',
                    group: 'Gemini',
                },
            ],
        });
        history.observe({
            provider: 'antigravity',
            observedAt: now,
            windows: [
                {
                    windowMinutes: WEEK_MINUTES,
                    usedPercent: 10,
                    resetsAt,
                    scope: 'weekly',
                    group: 'Gemini',
                },
                {
                    windowMinutes: WEEK_MINUTES,
                    usedPercent: 25,
                    resetsAt,
                    scope: 'weekly',
                    group: 'Claude & GPT',
                },
            ],
        });
        expect(
            getStored()?.every((item) =>
                item.deltas.every(([, to]) => to >= Math.floor(now / 1000) - 14 * 86_400),
            ),
        ).toBe(true);
        const activity = history.buildActivity({
            today: '2026-12-24',
            timeZone: 'Asia/Shanghai',
            entries: [],
            priceOf: () => {},
        });
        expect(activity).toHaveLength(2);
        const gemini = activity.find((item) => item.group === 'Gemini');
        const claude = activity.find((item) => item.group === 'Claude & GPT');
        expect(gemini?.days).toEqual([{ date: '2026-12-24', usedPercent: 10 }]);
        expect(claude?.days).toEqual([{ date: '2026-12-24', usedPercent: 25 }]);
    });

    it('calls extraExternalEntries lazily only when a span crosses a local day', () => {
        const now = Date.parse('2026-12-23T12:00:00Z');
        const { database } = makeDatabase();
        const history = new WeeklyLimitHistory(database, () => now);
        history.observe({
            provider: 'codex',
            observedAt: now,
            windows: [
                {
                    windowMinutes: WEEK_MINUTES,
                    usedPercent: 8,
                    resetsAt: now + 7 * DAY_MS,
                    scope: 'weekly',
                },
            ],
        });
        const extra = vi.fn(() => []);
        const activity = history.buildActivity({
            today: '2026-12-23',
            timeZone: 'UTC',
            entries: [],
            extraExternalEntries: extra,
            priceOf: () => {},
        });
        expect(extra).not.toHaveBeenCalled();
        expect(activity[0]?.isEstimated).toBeUndefined();
    });
});
