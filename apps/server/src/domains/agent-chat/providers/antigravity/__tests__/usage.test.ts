import { describe, expect, it } from 'vitest';

import { antigravityUsage, parseAntigravityAutoCompactOverride } from '../items';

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
