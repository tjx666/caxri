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

function antigravitySample(
    at: number,
    model: string,
    overrides: Partial<ConversationRequestSample> = {},
): ConversationRequestSample {
    return sample(at, {
        model,
        cacheTtlMinutes: 60,
        cacheTtlSource: 'estimated',
        ...overrides,
    });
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

        expect(result.breaks.map((item) => item.kind)).toEqual(['model', 'model', 'ttl']);
        expect(result.breaks[0]).toMatchObject({
            fromModel: 'gemini-pro-orchestrator',
            toModel: 'gemini-flash-worker-agy',
            fromResolvedModel: 'gemini-4-carbon',
            toResolvedModel: 'gemini-helium',
        });
        expect(result.breaks[1]).toMatchObject({
            fromModel: 'gemini-flash-worker-agy',
            toModel: 'gemini-pro-orchestrator',
            fromResolvedModel: 'gemini-helium',
            toResolvedModel: 'gemini-4-carbon',
        });
        expect(result.breaks[2].fromModel).toBeUndefined();
        expect(result.breaks[2].idleMs).toBe(67 * 60_000);
        expect(result.cacheTtl).toEqual({ kind: 'estimated', minutes: 60 });
    });

    it('avoids false positives on 1-step heterogeneous switches with asymmetric system prompts', () => {
        const result = analyzeSessionCacheBreaks(
            'antigravity',
            [
                antigravitySample(T0, 'gemini-flash-worker-agy', { input: 131_400, output: 800 }),
                // Orchestrator has a ~14K longer static system prompt than the worker.
                antigravitySample(T0 + 10_000, 'gemini-pro-orchestrator', {
                    input: 145_800,
                    cacheRead: 0,
                    output: 2_500,
                }),
                // 1-step return to worker hits its warm 131.4K prefix despite the orchestrator's larger prompt.
                antigravitySample(T0 + 20_000, 'gemini-flash-worker-agy', {
                    input: 6_700,
                    cacheRead: 131_400,
                    output: 600,
                }),
            ],
            () => PRICE,
            0,
            { kind: 'estimated', minutes: 60 },
        );

        expect(result.breaks).toHaveLength(1);
        expect(result.breaks[0]).toMatchObject({
            kind: 'model',
            fromModel: 'gemini-flash-worker-agy',
            toModel: 'gemini-pro-orchestrator',
            expected: 131_400,
        });
    });

    it('reports multi-step cross-model catch-up as a model break even when the old prefix survives', () => {
        const result = analyzeSessionCacheBreaks(
            'antigravity',
            [
                antigravitySample(T0, 'gemini-pro-orchestrator', { input: 103_000, output: 500 }),
                antigravitySample(T0 + 10_000, 'gemini-flash-worker-agy', {
                    input: 96_000,
                    output: 600,
                }),
                antigravitySample(T0 + 2 * 60_000, 'gemini-flash-worker-agy', {
                    cacheRead: 96_000,
                    input: 18_000,
                    output: 700,
                }),
                antigravitySample(T0 + 4 * 60_000, 'gemini-flash-worker-agy', {
                    cacheRead: 114_000,
                    input: 17_000,
                    output: 800,
                }),
                // Returning to orchestrator keeps its 103K prefix, but must re-ingest ~35K of worker growth.
                antigravitySample(T0 + 5 * 60_000, 'gemini-pro-orchestrator', {
                    cacheRead: 103_000,
                    input: 42_000,
                    output: 900,
                }),
            ],
            () => PRICE,
            0,
            { kind: 'estimated', minutes: 60 },
        );

        expect(result.breaks.map((item) => item.kind)).toEqual(['model', 'model']);
        expect(result.breaks[0]).toMatchObject({
            fromModel: 'gemini-pro-orchestrator',
            toModel: 'gemini-flash-worker-agy',
            expected: 96_000,
            rewritten: 96_000,
        });
        expect(result.breaks[1]).toMatchObject({
            kind: 'model',
            fromModel: 'gemini-flash-worker-agy',
            toModel: 'gemini-pro-orchestrator',
            fromResolvedModel: 'gemini-helium',
            toResolvedModel: 'gemini-4-carbon',
            expected: 139_300,
            kept: 103_000,
            rewritten: 36_300,
            idleMs: 5 * 60_000,
        });
    });

    it('attributes warm return early eviction (< TTL) as model without truncating expected, and expiry (> TTL) as ttl', () => {
        const earlyEviction = analyzeSessionCacheBreaks(
            'antigravity',
            [
                antigravitySample(T0, 'gemini-pro-orchestrator', { input: 77_000, output: 500 }),
                antigravitySample(T0 + 60_000, 'gemini-flash-worker-agy', {
                    input: 70_000,
                    output: 600,
                }),
                antigravitySample(T0 + 5 * 60_000, 'gemini-flash-worker-agy', {
                    cacheRead: 70_000,
                    input: 35_000,
                    output: 700,
                }),
                // Returning after 9m (< 60m TTL) with cacheRead = 0 is an early eviction, not a prefix break.
                antigravitySample(T0 + 9 * 60_000, 'gemini-pro-orchestrator', {
                    cacheRead: 0,
                    input: 114_000,
                    output: 500,
                }),
            ],
            () => PRICE,
            0,
            { kind: 'estimated', minutes: 60 },
        );

        expect(earlyEviction.breaks.map((item) => item.kind)).toEqual(['model', 'model']);
        expect(earlyEviction.breaks[1]).toMatchObject({
            kind: 'model',
            fromModel: 'gemini-flash-worker-agy',
            toModel: 'gemini-pro-orchestrator',
            fromResolvedModel: 'gemini-helium',
            toResolvedModel: 'gemini-4-carbon',
            expected: 113_200,
            kept: 0,
            rewritten: 113_200,
            idleMs: 9 * 60_000,
        });

        const ttlExpired = analyzeSessionCacheBreaks(
            'antigravity',
            [
                antigravitySample(T0, 'gemini-flash-worker-agy', { input: 148_000, output: 500 }),
                antigravitySample(T0 + 60_000, 'gemini-pro-orchestrator', {
                    input: 160_000,
                    output: 600,
                }),
                antigravitySample(T0 + 70 * 60_000 - 10_000, 'gemini-pro-orchestrator', {
                    cacheRead: 160_000,
                    input: 88_000,
                    output: 1_000,
                }),
                // Returning after 70m (> 60m TTL) with cacheRead = 0 attributes ttl with idleMs from the worker's last request.
                antigravitySample(T0 + 70 * 60_000, 'gemini-flash-worker-agy', {
                    cacheRead: 0,
                    input: 233_000,
                    output: 500,
                }),
            ],
            () => PRICE,
            0,
            { kind: 'estimated', minutes: 60 },
        );

        expect(ttlExpired.breaks.map((item) => item.kind)).toEqual(['model', 'ttl']);
        expect(ttlExpired.breaks[1]).toMatchObject({
            kind: 'ttl',
            expected: 233_000,
            kept: 0,
            rewritten: 233_000,
            idleMs: 70 * 60_000,
            ttlMinutes: 60,
        });
        expect(ttlExpired.breaks[1].fromModel).toBeUndefined();

        // If the returning model still reads its own prefix even past 60m, catch-up stays a model break, not ttl.
        const keptOwnPrefixPastTtl = analyzeSessionCacheBreaks(
            'antigravity',
            [
                antigravitySample(T0, 'gemini-pro-orchestrator', { input: 100_000, output: 500 }),
                antigravitySample(T0 + 60_000, 'gemini-flash-worker-agy', {
                    input: 95_000,
                    output: 500,
                }),
                antigravitySample(T0 + 65 * 60_000, 'gemini-flash-worker-agy', {
                    cacheRead: 95_000,
                    input: 40_000,
                    output: 500,
                }),
                antigravitySample(T0 + 65 * 60_000 + 5_000, 'gemini-pro-orchestrator', {
                    cacheRead: 100_000,
                    input: 41_000,
                    output: 500,
                }),
            ],
            () => PRICE,
            0,
            { kind: 'estimated', minutes: 60 },
        );

        expect(keptOwnPrefixPastTtl.breaks.map((item) => item.kind)).toEqual(['model', 'model']);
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
        expect(claude.breaks.map((item) => item.kind)).toEqual(['model', 'model']);
        expect(claude.breaks[1]).toMatchObject({
            fromModel: 'claude-sonnet',
            toModel: 'claude-opus',
            ttlMinutes: 60,
        });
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

        expect(result.breaks.map((item) => item.kind)).toEqual(['ttl', 'model', 'model']);
        expect(result.breaks[0].ttlMinutes).toBe(5);
        expect(result.breaks[0].rewriteUsd).toBeCloseTo(30_000 * 2e-6);
        expect(result.breaks[2]).toMatchObject({
            fromModel: 'claude-opus',
            toModel: 'claude-sonnet',
            ttlMinutes: 60,
        });
        expect(result.breaks[2].rewriteUsd).toBeCloseTo(30_000 * 1.25e-6);
    });
});
