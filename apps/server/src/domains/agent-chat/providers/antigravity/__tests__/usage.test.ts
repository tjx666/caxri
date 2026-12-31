import { beforeEach, describe, expect, it, vi } from 'vitest';

const agentMocks = vi.hoisted(() => ({
    readAntigravityLatestGenerationUsage: vi.fn(),
    isAntigravityLatestStepCheckpoint: vi.fn(() => false),
}));

vi.mock('../../../../agents', () => ({
    readAntigravityLatestGenerationUsage: agentMocks.readAntigravityLatestGenerationUsage,
    isAntigravityLatestStepCheckpoint: agentMocks.isAntigravityLatestStepCheckpoint,
}));

import { AntigravityContextUsage } from '../context-usage';
import {
    antigravityUsage,
    antigravityUsageBreakdown,
    parseAntigravityAutoCompactOverride,
} from '../items';

describe('antigravityUsage', () => {
    it('reads the standard usage total with an estimated cache lifetime', () => {
        expect(
            antigravityUsage({ stopReason: 'end_turn', usage: { totalTokens: 900 } }, undefined, 5),
        ).toEqual({ totalTokens: 900, cacheTtlMinutes: 60, lastResponseAt: 5 });
        expect(antigravityUsage({ stopReason: 'end_turn' }, undefined, 5)).toBeUndefined();
    });

    it('prefers the context a usage_update reported, with its window', () => {
        expect(
            antigravityUsage(
                { stopReason: 'end_turn', usage: { totalTokens: 900 } },
                { used: 8_693, size: 1_048_576 },
                5,
            ),
        ).toEqual({
            totalTokens: 8_693,
            contextWindow: 1_048_576,
            cacheTtlMinutes: 60,
            lastResponseAt: 5,
        });
    });

    it('omits lastResponseAt when respondedAt is null (session/load replay)', () => {
        expect(antigravityUsage(undefined, { used: 220_000, size: 1_048_576 }, null)).toEqual({
            totalTokens: 220_000,
            contextWindow: 1_048_576,
            cacheTtlMinutes: 60,
        });
    });

    it('applies AGY_CLI_AUTO_COMPACT_OVERRIDE when smaller than the reported window', () => {
        expect(antigravityUsage(undefined, { used: 220_000, size: 1_048_576 }, 5, '250K')).toEqual({
            totalTokens: 220_000,
            contextWindow: 1_048_576,
            compactWindow: 250_000,
            autoCompactThreshold: 250_000,
            cacheTtlMinutes: 60,
            lastResponseAt: 5,
        });
        expect(
            antigravityUsage(undefined, { used: 220_000, size: 1_048_576 }, null, '25%'),
        ).toEqual({
            totalTokens: 220_000,
            contextWindow: 1_048_576,
            compactWindow: 262_144,
            autoCompactThreshold: 262_144,
            cacheTtlMinutes: 60,
        });
        expect(antigravityUsage(undefined, { used: 100_000, size: 200_000 }, 5, '800K')).toEqual({
            totalTokens: 100_000,
            contextWindow: 200_000,
            cacheTtlMinutes: 60,
            lastResponseAt: 5,
        });
        expect(
            antigravityUsage(undefined, { used: 100_000, size: 1_048_576 }, 5, 'invalid'),
        ).toEqual({
            totalTokens: 100_000,
            contextWindow: 1_048_576,
            cacheTtlMinutes: 60,
            lastResponseAt: 5,
        });
    });

    it('includes aligned generation breakdown alongside compact override', () => {
        expect(
            antigravityUsage(undefined, { used: 172_389, size: 1_048_576 }, 5, '280K', {
                input: 2_444,
                output: 109,
                cacheRead: 169_945,
                cacheWrite: 1_000,
            }),
        ).toEqual({
            totalTokens: 172_389,
            contextWindow: 1_048_576,
            compactWindow: 280_000,
            autoCompactThreshold: 280_000,
            breakdown: [
                { label: 'Cached input', tokens: 169_945 },
                { label: 'New input', tokens: 3_444 },
                { label: 'Output', tokens: 109 },
            ],
            cacheTtlMinutes: 60,
            lastResponseAt: 5,
        });
    });
});

describe('antigravityUsageBreakdown', () => {
    it('combines input and cacheWrite into New input and omits zero rows', () => {
        expect(
            antigravityUsageBreakdown(
                { input: 800, output: 100, cacheRead: 0, cacheWrite: 0 },
                850,
            ),
        ).toEqual([
            { label: 'New input', tokens: 800 },
            { label: 'Output', tokens: 100 },
        ]);
        expect(
            antigravityUsageBreakdown(
                { input: 10_000, output: 0, cacheRead: 90_000, cacheWrite: 2_000 },
                102_000,
            ),
        ).toEqual([
            { label: 'Cached input', tokens: 90_000 },
            { label: 'New input', tokens: 12_000 },
        ]);
    });

    it('accepts totals matching either prompt or prompt + output', () => {
        const generation = { input: 200, output: 2_500, cacheRead: 800, cacheWrite: 0 };
        expect(antigravityUsageBreakdown(generation, 1_000)).toEqual([
            { label: 'Cached input', tokens: 800 },
            { label: 'New input', tokens: 200 },
        ]);
        expect(antigravityUsageBreakdown(generation, 3_500)).toEqual([
            { label: 'Cached input', tokens: 800 },
            { label: 'New input', tokens: 200 },
            { label: 'Output', tokens: 2_500 },
        ]);
    });

    it('omits missing, zero, or mismatched rows', () => {
        expect(antigravityUsageBreakdown(undefined, 172_000)).toBeUndefined();
        expect(
            antigravityUsageBreakdown(
                { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                172_000,
            ),
        ).toBeUndefined();
        // Pre-compaction large row vs post-compaction small total.
        expect(
            antigravityUsageBreakdown(
                { input: 50_000, output: 1_000, cacheRead: 200_000, cacheWrite: 0 },
                35_000,
            ),
        ).toBeUndefined();
        // Small auxiliary call vs large conversation context.
        expect(
            antigravityUsageBreakdown(
                { input: 400, output: 100, cacheRead: 0, cacheWrite: 0 },
                172_000,
            ),
        ).toBeUndefined();
    });
});

describe('parseAntigravityAutoCompactOverride', () => {
    it.each([
        ['250000', 1_000_000, 250_000],
        [' 250K ', 1_000_000, 250_000],
        ['250.5k', 1_000_000, 250_500],
        ['0.5M', 1_000_000, 500_000],
        ['.25m', 1_000_000, 250_000],
        // IEEE-754 floating-point math produces 289999.99999999994; exact decimals must yield 290000.
        ['0.29M', 1_000_000, 290_000],
        ['80%', 1_048_576, 838_860],
        ['25%', 1_000_000, 250_000],
        ['250K', undefined, 250_000],
    ])('parses %s with window %s as %s', (raw, contextWindow, expected) => {
        expect(parseAntigravityAutoCompactOverride(raw, contextWindow)).toBe(expected);
    });

    it.each([
        [undefined, 1_000_000],
        ['', 1_000_000],
        [' '.repeat(3), 1_000_000],
        ['0', 1_000_000],
        ['-250K', 1_000_000],
        ['120%', 1_000_000],
        ['100%', 1_000_000],
        ['25%', undefined],
        ['800K', 200_000],
        ['200K', 200_000],
        ['1e5', 1_000_000],
        ['250G', 1_000_000],
        ['abc', 1_000_000],
    ])('rejects %s with window %s', (raw, contextWindow) => {
        expect(parseAntigravityAutoCompactOverride(raw, contextWindow)).toBeUndefined();
    });
});

describe('AntigravityContextUsage observed cache TTL', () => {
    beforeEach(() => {
        agentMocks.readAntigravityLatestGenerationUsage.mockReset();
        agentMocks.isAntigravityLatestStepCheckpoint.mockReset();
        agentMocks.isAntigravityLatestStepCheckpoint.mockReturnValue(false);
    });

    it('extends TTL on a warm pause hit, ignores tool-continuation turns, and resets after compaction', () => {
        let now = 1_700_000_000_000;
        const tracker = new AntigravityContextUsage({
            agentEnvironment: {} as never,
            autoCompactOverride: undefined,
            sessionId: () => 'session-1',
            model: () => 'gemini-3-pro',
            now: () => now,
        });

        agentMocks.readAntigravityLatestGenerationUsage.mockReturnValue({
            input: 2_000,
            output: 200,
            cacheRead: 88_000,
            cacheWrite: 0,
        });
        const first = tracker.observeContextUsage(90_000, 1_000_000, {
            isCompactionTurn: false,
            isActiveTurn: true,
            isReplaying: false,
            lastResponseAt: null,
        });
        expect(first?.cacheTtlMinutes).toBe(60);

        // Tool-continuation turn (canClassifyPause: false) must not extend TTL even after a long gap.
        now += 75 * 60_000;
        agentMocks.readAntigravityLatestGenerationUsage.mockReturnValue({
            input: 2_000,
            output: 200,
            cacheRead: 90_000,
            cacheWrite: 0,
        });
        const toolContinuation = tracker.observeContextUsage(92_000, 1_000_000, {
            isCompactionTurn: false,
            isActiveTurn: true,
            isReplaying: false,
            lastResponseAt: now - 75 * 60_000,
            canClassifyPause: false,
        });
        expect(toolContinuation?.cacheTtlMinutes).toBe(60);

        // A real pause turn with a verified cache hit extends the observed TTL.
        now += 75 * 60_000;
        agentMocks.readAntigravityLatestGenerationUsage.mockReturnValue({
            input: 2_000,
            output: 200,
            cacheRead: 92_000,
            cacheWrite: 0,
        });
        const extended = tracker.readTurnUsage(
            { stopReason: 'end_turn', usage: { totalTokens: 94_000 } },
            true,
        );
        expect(extended?.cacheTtlMinutes).toBe(75);

        // Compaction clears the previous prompt baseline so the next small-hit turn is not misread as expiry.
        tracker.markCompacted();
        now += 15 * 60_000;
        agentMocks.readAntigravityLatestGenerationUsage.mockReturnValue({
            input: 60_000,
            output: 200,
            cacheRead: 5_000,
            cacheWrite: 0,
        });
        const postCompact = tracker.observeContextUsage(65_000, 1_000_000, {
            isCompactionTurn: false,
            isActiveTurn: true,
            isReplaying: false,
            lastResponseAt: now - 15 * 60_000,
        });
        expect(postCompact?.cacheTtlMinutes).toBe(75);
    });

    it('tightens TTL on a confirmed pause miss shorter than the 60-minute default', () => {
        let now = 1_700_000_000_000;
        const tracker = new AntigravityContextUsage({
            agentEnvironment: {} as never,
            autoCompactOverride: undefined,
            sessionId: () => 'session-2',
            model: () => 'gemini-3-pro',
            now: () => now,
        });

        agentMocks.readAntigravityLatestGenerationUsage.mockReturnValue({
            input: 2_000,
            output: 200,
            cacheRead: 88_000,
            cacheWrite: 0,
        });
        tracker.observeContextUsage(90_000, 1_000_000, {
            isCompactionTurn: false,
            isActiveTurn: true,
            isReplaying: false,
            lastResponseAt: null,
        });

        now += 25 * 60_000;
        agentMocks.readAntigravityLatestGenerationUsage.mockReturnValue({
            input: 92_000,
            output: 200,
            cacheRead: 0,
            cacheWrite: 0,
        });
        const tightened = tracker.observeContextUsage(92_000, 1_000_000, {
            isCompactionTurn: false,
            isActiveTurn: true,
            isReplaying: false,
            lastResponseAt: now - 25 * 60_000,
        });
        expect(tightened?.cacheTtlMinutes).toBe(25);
    });
});
