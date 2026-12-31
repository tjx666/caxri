import type { AgentChatContextChange } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { analyzeContextCache } from '../cache-analysis';
import { MINUTE, request } from './fixtures';

describe('analyzeContextCache', () => {
    it('reports no break while each request reads the previous prompt back', () => {
        const analysis = analyzeContextCache(
            [
                request(0, { cacheWrite: 20_000 }),
                request(MINUTE, { cacheRead: 20_000, cacheWrite: 1_000 }),
                request(2 * MINUTE, { cacheRead: 21_000, cacheWrite: 500 }),
            ],
            [],
            5,
        );
        expect(analysis.breaks).toEqual([]);
        expect(analysis.misses).toBe(0);
        expect(analysis.readTokens).toBe(41_000);
        expect(analysis.writeTokens).toBe(21_500);
        expect(analysis.hitRate).toBeCloseTo(41_000 / (41_000 + 21_500 + 6));
    });

    it('ignores a small loss under the status line threshold', () => {
        const analysis = analyzeContextCache(
            [
                request(0, { cacheWrite: 100_000 }),
                request(MINUTE, { cacheRead: 98_500, cacheWrite: 1_600 }),
            ],
            [],
            5,
        );
        expect(analysis.breaks).toEqual([]);
    });

    it('classifies breaks as compaction, model switch, expiry, then a changed prefix', () => {
        const analysis = analyzeContextCache(
            [
                request(0, { cacheWrite: 50_000, model: 'claude-opus-4-5' }),
                request(MINUTE, {
                    cacheRead: 13_000,
                    cacheWrite: 9_000,
                    afterCompaction: true,
                    model: 'claude-opus-4-5',
                }),
                request(2 * MINUTE, {
                    cacheRead: 0,
                    cacheWrite: 22_000,
                    model: 'claude-sonnet-4-5',
                }),
                request(20 * MINUTE, {
                    cacheRead: 0,
                    cacheWrite: 22_000,
                    cacheWriteUsd: 0.08,
                    model: 'claude-sonnet-4-5',
                }),
                request(21 * MINUTE, {
                    cacheRead: 13_000,
                    cacheWrite: 9_000,
                    model: 'claude-sonnet-4-5',
                }),
            ],
            [],
            5,
        );
        expect(analysis.breaks.map((item) => item.kind)).toEqual([
            'compaction',
            'model',
            'ttl',
            'prefix',
        ]);
        expect(analysis.breaks[1]).toMatchObject({
            fromModel: 'claude-opus-4-5',
            toModel: 'claude-sonnet-4-5',
        });
        expect(analysis.breaks[2]).toMatchObject({
            kept: 0,
            expected: 22_002,
            rewritten: 22_000,
            rewriteUsd: 0.08,
        });
        expect(analysis.points[3].breakKind).toBe('ttl');
        // Compaction is an expected rebuild, not a miss.
        expect(analysis.misses).toBe(3);
        expect(analysis.missTokens).toBe(22_000 + 22_000 + 9_000);
        expect(analysis.missUsd).toBeCloseTo(0.08);
        expect(analysis.hasUnpricedWrites).toBe(true);
    });

    it('uses the hour lifetime once a request reports it', () => {
        const analysis = analyzeContextCache(
            [
                request(0, { cacheWrite: 30_000, cacheTtlMinutes: 60 }),
                request(30 * MINUTE, { cacheRead: 0, cacheWrite: 30_000, cacheTtlMinutes: 60 }),
            ],
            [],
            5,
        );
        expect(analysis.ttlMinutes).toBe(60);
        expect(analysis.breaks[0].kind).toBe('prefix');
    });

    it('attributes the prefix changes noticed since the previous request', () => {
        const changes: AgentChatContextChange[] = [
            { at: 10, kind: 'skillsAdded', names: ['old'] },
            {
                at: MINUTE + 20_000,
                kind: 'mcpToolsAdded',
                names: ['mcp__github__search'],
                tokenDelta: 4_000,
            },
        ];
        const analysis = analyzeContextCache(
            [
                request(MINUTE / 2, { cacheWrite: 30_000 }),
                request(2 * MINUTE, { cacheRead: 12_000, cacheWrite: 22_000 }),
            ],
            changes,
            5,
        );
        expect(analysis.breaks[0].changes).toEqual([changes[1]]);
    });

    it('uses per-model warm baselines within an epoch and attributes changes since that baseline', () => {
        const changes: AgentChatContextChange[] = [
            { at: 2 * MINUTE + 30_000, kind: 'skillsAdded', names: ['new-skill'] },
        ];
        const analysis = analyzeContextCache(
            [
                request(0, { model: 'planner', cacheWrite: 50_000 }),
                request(MINUTE, { model: 'worker', cacheRead: 0, cacheWrite: 40_000 }),
                request(2 * MINUTE, { model: 'planner', cacheRead: 50_000, cacheWrite: 1_000 }),
                request(3 * MINUTE, { model: 'worker', cacheRead: 40_000, cacheWrite: 1_000 }),
                request(4 * MINUTE, { model: 'planner', cacheRead: 10_000, cacheWrite: 41_000 }),
            ],
            changes,
            5,
        );

        expect(analysis.breaks.map((item) => item.kind)).toEqual(['model', 'model']);
        expect(analysis.breaks[0]).toMatchObject({ fromModel: 'planner', toModel: 'worker' });
        expect(analysis.breaks[1]).toMatchObject({ fromModel: 'worker', toModel: 'planner' });
        expect(analysis.breaks[1].changes).toEqual(changes);
    });

    it('avoids false positives on 1-step heterogeneous switches with asymmetric system prompts', () => {
        const analysis = analyzeContextCache(
            [
                request(0, {
                    model: 'worker',
                    cacheWrite: 131_400,
                    output: 800,
                    cacheTtlMinutes: 60,
                }),
                request(10_000, {
                    model: 'planner',
                    cacheRead: 0,
                    cacheWrite: 145_800,
                    output: 2_500,
                    cacheTtlMinutes: 60,
                }),
                request(20_000, {
                    model: 'worker',
                    cacheRead: 131_400,
                    cacheWrite: 6_700,
                    output: 600,
                    cacheTtlMinutes: 60,
                }),
            ],
            [],
            60,
        );

        expect(analysis.breaks).toHaveLength(1);
        expect(analysis.breaks[0]).toMatchObject({
            kind: 'model',
            fromModel: 'worker',
            toModel: 'planner',
            expected: 131_402,
        });
    });

    it('reports multi-step cross-model catch-up as a model break with accurate expected tokens', () => {
        const analysis = analyzeContextCache(
            [
                request(0, {
                    model: 'planner',
                    cacheWrite: 103_000,
                    output: 500,
                    cacheTtlMinutes: 60,
                }),
                request(MINUTE, {
                    model: 'worker',
                    cacheRead: 0,
                    cacheWrite: 96_000,
                    output: 600,
                    cacheTtlMinutes: 60,
                }),
                request(2 * MINUTE, {
                    model: 'worker',
                    cacheRead: 96_000,
                    cacheWrite: 18_000,
                    output: 700,
                    cacheTtlMinutes: 60,
                }),
                request(3 * MINUTE, {
                    model: 'worker',
                    cacheRead: 114_000,
                    cacheWrite: 17_000,
                    output: 800,
                    cacheTtlMinutes: 60,
                }),
                request(4 * MINUTE, {
                    model: 'planner',
                    cacheRead: 103_000,
                    cacheWrite: 42_000,
                    output: 900,
                    cacheTtlMinutes: 60,
                }),
            ],
            [],
            60,
        );

        expect(analysis.breaks.map((item) => item.kind)).toEqual(['model', 'model']);
        expect(analysis.breaks[1]).toMatchObject({
            kind: 'model',
            fromModel: 'worker',
            toModel: 'planner',
            expected: 139_302,
            kept: 103_000,
            rewritten: 42_000,
            idleMs: 4 * MINUTE,
        });
    });

    it('classifies warm return early eviction as model without truncating expected, and expiry past TTL as ttl', () => {
        const earlyEviction = analyzeContextCache(
            [
                request(0, {
                    model: 'planner',
                    cacheWrite: 77_000,
                    output: 500,
                    cacheTtlMinutes: 60,
                }),
                request(MINUTE, {
                    model: 'worker',
                    cacheRead: 0,
                    cacheWrite: 70_000,
                    output: 600,
                    cacheTtlMinutes: 60,
                }),
                request(5 * MINUTE, {
                    model: 'worker',
                    cacheRead: 70_000,
                    cacheWrite: 35_000,
                    output: 700,
                    cacheTtlMinutes: 60,
                }),
                request(9 * MINUTE, {
                    model: 'planner',
                    cacheRead: 0,
                    cacheWrite: 114_000,
                    output: 500,
                    cacheTtlMinutes: 60,
                }),
            ],
            [],
            60,
        );

        expect(earlyEviction.breaks.map((item) => item.kind)).toEqual(['model', 'model']);
        expect(earlyEviction.breaks[1]).toMatchObject({
            kind: 'model',
            fromModel: 'worker',
            toModel: 'planner',
            expected: 113_202,
            kept: 0,
            rewritten: 114_000,
            idleMs: 9 * MINUTE,
        });

        const ttlExpired = analyzeContextCache(
            [
                request(0, {
                    model: 'worker',
                    cacheWrite: 148_000,
                    output: 500,
                    cacheTtlMinutes: 60,
                }),
                request(MINUTE, {
                    model: 'planner',
                    cacheRead: 0,
                    cacheWrite: 160_000,
                    output: 600,
                    cacheTtlMinutes: 60,
                }),
                request(70 * MINUTE - 10_000, {
                    model: 'planner',
                    cacheRead: 160_000,
                    cacheWrite: 88_000,
                    output: 1_000,
                    cacheTtlMinutes: 60,
                }),
                request(70 * MINUTE, {
                    model: 'worker',
                    cacheRead: 0,
                    cacheWrite: 233_000,
                    output: 500,
                    cacheTtlMinutes: 60,
                }),
            ],
            [],
            60,
        );

        expect(ttlExpired.breaks.map((item) => item.kind)).toEqual(['model', 'ttl']);
        expect(ttlExpired.breaks[1]).toMatchObject({
            kind: 'ttl',
            expected: 233_002,
            kept: 0,
            rewritten: 233_000,
            idleMs: 70 * MINUTE,
            ttlMinutes: 60,
        });
        expect(ttlExpired.breaks[1].fromModel).toBeUndefined();

        const keptOwnPrefixPastTtl = analyzeContextCache(
            [
                request(0, {
                    model: 'planner',
                    cacheWrite: 100_000,
                    output: 500,
                    cacheTtlMinutes: 60,
                }),
                request(MINUTE, {
                    model: 'worker',
                    cacheRead: 0,
                    cacheWrite: 95_000,
                    output: 500,
                    cacheTtlMinutes: 60,
                }),
                request(65 * MINUTE, {
                    model: 'worker',
                    cacheRead: 95_000,
                    cacheWrite: 40_000,
                    output: 500,
                    cacheTtlMinutes: 60,
                }),
                request(65 * MINUTE + 5_000, {
                    model: 'planner',
                    cacheRead: 100_000,
                    cacheWrite: 41_000,
                    output: 500,
                    cacheTtlMinutes: 60,
                }),
            ],
            [],
            60,
        );

        expect(keptOwnPrefixPastTtl.breaks.map((item) => item.kind)).toEqual(['model', 'model']);
    });

    it('keeps each model TTL on consecutive read-only misses after alternating back', () => {
        const analysis = analyzeContextCache(
            [
                request(0, { model: 'claude-opus', cacheWrite: 30_000, cacheTtlMinutes: 60 }),
                request(MINUTE, {
                    model: 'claude-sonnet',
                    cacheRead: 0,
                    cacheWrite: 30_000,
                    cacheTtlMinutes: 5,
                }),
                request(2 * MINUTE, { model: 'claude-opus', cacheRead: 30_000, cacheWrite: 0 }),
                request(10 * MINUTE, {
                    model: 'claude-opus',
                    cacheRead: 0,
                    cacheWrite: 30_000,
                }),
            ],
            [],
            5,
        );

        expect(analysis.breaks.map((item) => item.kind)).toEqual(['model', 'prefix']);
        expect(analysis.breaks[1].ttlMinutes).toBe(60);
    });

    it('extends observed TTL when a large prompt survives a pause longer than the fallback TTL', () => {
        const analysis = analyzeContextCache(
            [
                request(0, { model: 'claude-opus', cacheWrite: 60_000 }),
                request(25 * MINUTE, {
                    model: 'claude-opus',
                    cacheRead: 60_000,
                    cacheWrite: 1_000,
                }),
            ],
            [],
            5,
        );
        expect(analysis.breaks).toEqual([]);
        expect(analysis.ttlMinutes).toBe(25);
    });

    it('tightens observed TTL on a clean miss shorter than fallback, unless a prefix change explains it', () => {
        const cleanMiss = analyzeContextCache(
            [
                request(0, { model: 'claude-opus', cacheWrite: 60_000 }),
                request(20 * MINUTE, { model: 'claude-opus', cacheRead: 0, cacheWrite: 61_000 }),
            ],
            [],
            60,
        );
        expect(cleanMiss.ttlMinutes).toBe(20);

        const prefixChange: AgentChatContextChange[] = [
            { at: 19 * MINUTE, kind: 'skillsAdded', names: ['new-skill'] },
        ];
        const explainedMiss = analyzeContextCache(
            [
                request(0, { model: 'claude-opus', cacheWrite: 60_000 }),
                request(20 * MINUTE, { model: 'claude-opus', cacheRead: 0, cacheWrite: 61_000 }),
            ],
            prefixChange,
            60,
        );
        expect(explainedMiss.ttlMinutes).toBe(60);
    });
});

//END
