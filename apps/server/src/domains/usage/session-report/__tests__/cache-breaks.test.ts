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
});
