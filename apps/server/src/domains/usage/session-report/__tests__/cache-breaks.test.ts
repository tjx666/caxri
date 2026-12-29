import { describe, expect, it } from 'vitest';

import type { ModelPrice } from '../../pricing';
import { analyzeSessionCacheBreaks, contextBucketFor } from '../cache-breaks';
import type { ConversationRequestSample } from '../types';

const PRICE: ModelPrice = [1e-6, 5e-6, 1e-7, 1.25e-6, 2e-6];
const priceOf = (model: string) => (model.startsWith('claude') ? PRICE : undefined);

function sample(
    at: number,
    overrides: Partial<ConversationRequestSample> = {},
): ConversationRequestSample {
    return {
        at,
        model: 'claude-sonnet',
        input: 100,
        cacheRead: 0,
        cacheWrite: 0,
        cacheWrite1h: 0,
        output: 50,
        afterCompaction: false,
        contextFloorK: 0,
        ...overrides,
    };
}

describe('contextBucketFor', () => {
    it('classifies prompt sizes into the five reporting buckets', () => {
        expect(contextBucketFor(10_000)).toBe('lt_32k');
        expect(contextBucketFor(32_000)).toBe('32k_64k');
        expect(contextBucketFor(100_000)).toBe('64k_128k');
        expect(contextBucketFor(180_000)).toBe('128k_192k');
        expect(contextBucketFor(192_000)).toBe('gte_192k');
    });
});

describe('analyzeSessionCacheBreaks', () => {
    const T0 = Date.parse('2026-12-20T08:00:00.000Z');

    it('classifies compaction, model switch, TTL expiry, and prefix breaks distinctly', () => {
        const requests: ConversationRequestSample[] = [
            sample(T0, { cacheWrite: 50_000, cacheTtlMinutes: 5, loopLocalIndex: 0 }),
            sample(T0 + 30_000, {
                cacheRead: 10_000,
                cacheWrite: 20_000,
                afterCompaction: true,
                loopLocalIndex: 1,
            }),
            sample(T0 + 60_000, {
                model: 'claude-opus',
                cacheRead: 0,
                cacheWrite: 30_000,
                loopLocalIndex: 1,
            }),
            sample(T0 + 10 * 60_000, {
                model: 'claude-opus',
                cacheRead: 0,
                cacheWrite: 30_000,
                loopLocalIndex: 2,
            }),
            sample(T0 + 10 * 60_000 + 20_000, {
                model: 'claude-opus',
                cacheRead: 5_000,
                cacheWrite: 25_000,
                loopLocalIndex: 2,
            }),
        ];

        const result = analyzeSessionCacheBreaks('claude', requests, priceOf, 0);

        expect(result.breaks.map((item) => item.kind)).toEqual([
            'compaction',
            'model',
            'ttl',
            'prefix',
        ]);
        expect(result.compactions).toBe(1);
        expect(result.misses).toBe(3);
        expect(result.breaks[0].loopIndex).toBe(2);
        expect(result.breaks[1]).toMatchObject({
            fromModel: 'claude-sonnet',
            toModel: 'claude-opus',
        });
        expect(result.missTokens).toBe(85_000);
        expect(result.missUsd).toBeCloseTo(85_000 * 1.25e-6);
    });

    it('tracks peak context, >=180K and >=200K calls, and bucket distribution', () => {
        const result = analyzeSessionCacheBreaks(
            'claude',
            [
                sample(T0, { cacheRead: 20_000 }),
                sample(T0 + 1000, { cacheRead: 185_000 }),
                sample(T0 + 2000, { cacheRead: 210_000 }),
            ],
            priceOf,
        );

        expect(result.peakContextTokens).toBe(210_100);
        expect(result.gte180kCalls).toBe(2);
        expect(result.gte200kCalls).toBe(1);
        expect(result.contextBuckets.find((b) => b.bucket === 'lt_32k')?.calls).toBe(1);
        expect(result.contextBuckets.find((b) => b.bucket === '128k_192k')?.calls).toBe(1);
        expect(result.contextBuckets.find((b) => b.bucket === 'gte_192k')?.calls).toBe(1);
    });

    it('compares warm model alternations against each model own baseline within an epoch', () => {
        const requests: ConversationRequestSample[] = [
            sample(T0, {
                model: 'gemini-pro-orchestrator',
                input: 100_000,
                cacheRead: 0,
                cacheTtlMinutes: 60,
                cacheTtlSource: 'estimated',
            }),
            sample(T0 + 60_000, {
                model: 'gemini-flash-worker-agy',
                input: 120_000,
                cacheRead: 0,
                cacheTtlMinutes: 60,
                cacheTtlSource: 'estimated',
            }),
            // Warm return to planner model: hits its own 100k cache.
            sample(T0 + 120_000, {
                model: 'gemini-pro-orchestrator',
                input: 2_000,
                cacheRead: 100_000,
                cacheTtlMinutes: 60,
                cacheTtlSource: 'estimated',
            }),
            // Warm return to worker model: hits its own 120k cache.
            sample(T0 + 180_000, {
                model: 'gemini-flash-worker-agy',
                input: 2_000,
                cacheRead: 120_000,
                cacheTtlMinutes: 60,
                cacheTtlSource: 'estimated',
            }),
            // Same-model prefix drop after returning to planner within TTL.
            sample(T0 + 240_000, {
                model: 'gemini-pro-orchestrator',
                input: 60_000,
                cacheRead: 42_000,
                cacheTtlMinutes: 60,
                cacheTtlSource: 'estimated',
            }),
            // Idle past 60m on worker model.
            sample(T0 + 70 * 60_000, {
                model: 'gemini-flash-worker-agy',
                input: 122_000,
                cacheRead: 0,
                cacheTtlMinutes: 60,
                cacheTtlSource: 'estimated',
            }),
        ];

        const result = analyzeSessionCacheBreaks('antigravity', requests, () => PRICE, 0, {
            kind: 'estimated',
            minutes: 60,
        });

        expect(result.breaks.map((item) => item.kind)).toEqual(['model', 'prefix', 'ttl']);
        expect(result.breaks[0]).toMatchObject({
            fromModel: 'gemini-pro-orchestrator',
            toModel: 'gemini-flash-worker-agy',
            fromResolvedModel: 'gemini-4-carbon',
            toResolvedModel: 'gemini-helium',
        });
        expect(result.breaks[1].fromModel).toBeUndefined();
        expect(result.breaks[2].fromModel).toBeUndefined();
        expect(result.cacheTtl).toEqual({ kind: 'estimated', minutes: 60 });
    });

    it('resets per-model warm baselines across compaction epochs', () => {
        const result = analyzeSessionCacheBreaks(
            'antigravity',
            [
                sample(T0, { model: 'gemini-pro-orchestrator', input: 80_000 }),
                sample(T0 + 10_000, {
                    model: 'gemini-flash-worker-agy',
                    input: 40_000,
                    afterCompaction: true,
                }),
                sample(T0 + 20_000, {
                    model: 'gemini-pro-orchestrator',
                    input: 50_000,
                    cacheRead: 0,
                }),
            ],
            () => PRICE,
        );

        expect(result.breaks.map((item) => item.kind)).toEqual(['compaction', 'model']);
    });

    it('preserves per-model exact TTL across read-only hits and never marks unlimited cache as ttl', () => {
        const claude = analyzeSessionCacheBreaks(
            'claude',
            [
                sample(T0, {
                    model: 'claude-opus',
                    cacheWrite: 30_000,
                    cacheTtlMinutes: 60,
                    cacheTtlSource: 'exact',
                }),
                sample(T0 + 60_000, {
                    model: 'claude-sonnet',
                    cacheWrite: 30_000,
                    cacheTtlMinutes: 5,
                    cacheTtlSource: 'exact',
                }),
                // Returning to opus after 10m with a read-only miss stays under opus's 60m TTL.
                sample(T0 + 10 * 60_000, {
                    model: 'claude-opus',
                    cacheRead: 0,
                    cacheWrite: 30_000,
                }),
            ],
            priceOf,
            0,
            { kind: 'exact', minutes: 5 },
        );
        expect(claude.breaks.map((item) => item.kind)).toEqual(['model', 'prefix']);
        expect(claude.modelCacheTtls.get('claude-opus')).toEqual({ kind: 'exact', minutes: 60 });
        expect(claude.modelCacheTtls.get('claude-sonnet')).toEqual({ kind: 'exact', minutes: 5 });

        const consecutiveOpus = analyzeSessionCacheBreaks(
            'claude',
            [
                sample(T0, {
                    model: 'claude-opus',
                    cacheWrite: 30_000,
                    cacheTtlMinutes: 60,
                    cacheTtlSource: 'exact',
                }),
                sample(T0 + 60_000, {
                    model: 'claude-sonnet',
                    cacheWrite: 30_000,
                    cacheTtlMinutes: 5,
                    cacheTtlSource: 'exact',
                }),
                // Returning to opus on a read-only hit, then missing on the next consecutive opus request at +10m.
                sample(T0 + 2 * 60_000, {
                    model: 'claude-opus',
                    cacheRead: 30_000,
                }),
                sample(T0 + 10 * 60_000, {
                    model: 'claude-opus',
                    cacheRead: 0,
                    cacheWrite: 30_000,
                }),
            ],
            priceOf,
            0,
            { kind: 'exact', minutes: 5 },
        );
        expect(consecutiveOpus.breaks.map((item) => item.kind)).toEqual(['model', 'prefix']);
        expect(consecutiveOpus.breaks[1].ttlMinutes).toBe(60);
        expect(consecutiveOpus.breaks[1].rewriteUsd).toBeCloseTo(30_000 * 2e-6);
        expect(consecutiveOpus.modelCacheTtls.get('claude-opus')).toEqual({
            kind: 'exact',
            minutes: 60,
        });

        const codexUnlimited = analyzeSessionCacheBreaks(
            'codex',
            [
                sample(T0, { model: 'gpt-5-codex', input: 30_000 }),
                sample(T0 + 120 * 60_000, { model: 'gpt-5-codex', input: 30_000, cacheRead: 0 }),
            ],
            () => PRICE,
            0,
            { kind: 'unlimited' },
        );
        expect(codexUnlimited.breaks.map((item) => item.kind)).toEqual(['prefix']);
        expect(codexUnlimited.cacheTtl).toEqual({ kind: 'unlimited' });
    });

    it('judges expiry against the baseline TTL and prices rewrites at the new request TTL', () => {
        const result = analyzeSessionCacheBreaks(
            'claude',
            [
                sample(T0, {
                    model: 'claude-sonnet',
                    cacheWrite: 30_000,
                    cacheTtlMinutes: 5,
                    cacheTtlSource: 'exact',
                }),
                // Idle 10m exceeds the 5m baseline cache even though the new request writes a 60m entry.
                sample(T0 + 10 * 60_000, {
                    model: 'claude-sonnet',
                    cacheRead: 0,
                    cacheWrite: 30_000,
                    cacheTtlMinutes: 60,
                    cacheTtlSource: 'exact',
                }),
                // Switch to opus, then return to sonnet after 10m (under sonnet's 60m baseline) writing a 5m entry.
                sample(T0 + 11 * 60_000, {
                    model: 'claude-opus',
                    cacheWrite: 30_000,
                    cacheTtlMinutes: 5,
                    cacheTtlSource: 'exact',
                }),
                sample(T0 + 20 * 60_000, {
                    model: 'claude-sonnet',
                    cacheRead: 0,
                    cacheWrite: 30_000,
                    cacheTtlMinutes: 5,
                    cacheTtlSource: 'exact',
                }),
            ],
            priceOf,
        );

        expect(result.breaks.map((item) => item.kind)).toEqual(['ttl', 'model', 'prefix']);
        expect(result.breaks[0].ttlMinutes).toBe(5);
        expect(result.breaks[0].rewriteUsd).toBeCloseTo(30_000 * 2e-6);
        expect(result.breaks[2].ttlMinutes).toBe(60);
        expect(result.breaks[2].rewriteUsd).toBeCloseTo(30_000 * 1.25e-6);
    });
});
