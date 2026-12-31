import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { ModelPrice } from '../pricing';
import {
    cacheSavingsOf,
    cacheWritePrice,
    costOf,
    estimateCacheRewriteUsd,
    estimateIdleCompactionMinTokens,
    estimateResponseUsd,
    idleCompactionBreakevenTokens,
    modelPriceCandidates,
    ModelPricing,
    modelUnitPrice,
    offlinePriceListFetch,
    projectLiteLlmPrices,
    ratesFor,
    resolveModelAlias,
} from '../pricing';

async function userDataPath() {
    const path = await mkdtemp(join(tmpdir(), 'caxri-usage-pricing-'));
    onTestFinished(() => rm(path, { recursive: true, force: true }));
    return path;
}

describe('modelPriceCandidates', () => {
    it('tries the exact name, provider prefixes, the undated name, then shorter variants', () => {
        const candidates = modelPriceCandidates('grok-4.7-build-20260101');

        expect(candidates.slice(0, 2)).toEqual([
            'grok-4.7-build-20260101',
            'anthropic/grok-4.7-build-20260101',
        ]);
        expect(candidates).toContain('grok-4.7-build');
        expect(candidates).toContain('xai/grok-4.7');
        expect(candidates).not.toContain('grok');
        expect(modelPriceCandidates('claude-opus-5-5[1m]').slice(0, 2)).toEqual([
            'claude-opus-5-5',
            'anthropic/claude-opus-5-5',
        ]);
    });

    it('expands Antigravity Orchestrator worker and Gemini 4 Helium aliases to gemini-helium', () => {
        expect(modelPriceCandidates('gemini-flash-worker-agy')).toContain('gemini/gemini-helium');
        expect(modelPriceCandidates('gemini-4-helium')).toContain('gemini/gemini-helium');
        expect(modelPriceCandidates('gemini-helium')).toContain('gemini/gemini-helium');
    });
});

describe('projectLiteLlmPrices', () => {
    it('keeps priced entries and skips the rest', () => {
        expect(
            projectLiteLlmPrices({
                'sample_spec': { max_tokens: 1 },
                'model-a': {
                    input_cost_per_token: 1e-6,
                    output_cost_per_token: 2e-6,
                    cache_read_input_token_cost: 1e-7,
                },
            }),
        ).toEqual({ 'model-a': [1e-6, 2e-6, 1e-7, null, null] });
    });

    it('keeps long-context tiers at thresholds the record can resolve, filling missing rates from the base', () => {
        expect(
            projectLiteLlmPrices({
                'model-b': {
                    input_cost_per_token: 3e-6,
                    output_cost_per_token: 15e-6,
                    cache_read_input_token_cost: 3e-7,
                    input_cost_per_token_above_200k_tokens: 6e-6,
                    output_cost_per_token_above_200k_tokens: 22.5e-6,
                    // 300k is not a context floor the usage record stores, so it cannot be applied.
                    input_cost_per_token_above_300k_tokens: 9e-6,
                    input_cost_per_token_above_200k_tokens_priority: 12e-6,
                    input_cost_per_token_priority: 12e-6,
                },
            }),
        ).toEqual({
            'model-b': [
                3e-6,
                15e-6,
                3e-7,
                null,
                null,
                {
                    tiers: [[200, 6e-6, 22.5e-6, 3e-7, null, null]],
                    serviceTiers: { priority: 4 },
                },
            ],
        });
    });
});

describe('long-context pricing', () => {
    const tiered: ModelPrice = [
        1e-6,
        2e-6,
        1e-7,
        null,
        null,
        { tiers: [[200, 2e-6, 3e-6, 2e-7, null, null]], serviceTiers: { priority: 2 } },
    ];
    const tokens = {
        input: 10,
        output: 10,
        cacheRead: 100,
        cacheWrite: 0,
        cacheWrite1h: 0,
        reasoning: 0,
    };

    it('bills a whole request at the tier its context exceeded', () => {
        expect(ratesFor(tiered, 128)).toEqual([1e-6, 2e-6, 1e-7, null, null]);
        expect(ratesFor(tiered, 200)).toEqual([2e-6, 3e-6, 2e-7, null, null]);
        expect(ratesFor(tiered, 1000)).toEqual([2e-6, 3e-6, 2e-7, null, null]);
        expect(costOf(tokens, tiered)).toBeCloseTo(10e-6 + 20e-6 + 10e-6);
        expect(costOf(tokens, tiered, { contextFloorK: 256 })).toBeCloseTo(20e-6 + 30e-6 + 20e-6);
        expect(cacheSavingsOf(tokens, tiered, { contextFloorK: 256 })).toBeCloseTo(100 * 1.8e-6);
    });

    it('scales a priority request by the multiplier the list states, and leaves an unknown tier at list price', () => {
        expect(costOf(tokens, tiered, { serviceTier: 'priority' })).toBeCloseTo(2 * 40e-6);
        expect(costOf(tokens, tiered, { contextFloorK: 272, serviceTier: 'priority' })).toBeCloseTo(
            2 * 70e-6,
        );
        expect(costOf(tokens, tiered, { serviceTier: 'flex' })).toBeCloseTo(40e-6);
    });
});

describe('ModelPricing', () => {
    it('drops a price list larger than the cap without buffering it whole', async () => {
        const path = await userDataPath();
        let pulled = 0;
        const chunk = new Uint8Array(1024 * 1024).fill(0x20);
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulled += 1;
                controller.enqueue(chunk);
            },
        });
        const pricing = new ModelPricing({
            userDataPath: path,
            fetch: () => Promise.resolve(new Response(body)),
            now: () => 1000,
        });
        await pricing.ensureFresh();

        expect(pricing.source).toBe('bundled');
        expect(pulled).toBeLessThanOrEqual(18);
    });

    it('serves the bundled list without a network call under the E2E fetch', async () => {
        const pricing = new ModelPricing({
            userDataPath: await userDataPath(),
            fetch: offlinePriceListFetch,
            now: () => 1000,
        });
        await pricing.ensureFresh();
        expect(pricing.source).toBe('bundled');
    });

    it('refreshes from the network once, caches the list, and reuses the cache', async () => {
        const path = await userDataPath();
        const fetch = vi.fn(() =>
            Promise.resolve(
                Response.json({ 'model-a': { input_cost_per_token: 3, output_cost_per_token: 4 } }),
            ),
        );
        const pricing = new ModelPricing({ userDataPath: path, fetch, now: () => 1000 });
        await Promise.all([pricing.ensureFresh(), pricing.ensureFresh()]);

        expect(fetch).toHaveBeenCalledOnce();
        expect(pricing.source).toBe('remote');
        expect(pricing.priceOf('anthropic/model-a-20260101')).toBeUndefined();
        expect(pricing.priceOf('model-a-20260101')).toEqual([3, 4, null, null, null]);
        const cached = await readFile(join(path, 'usage', 'model-prices.json'), 'utf8');
        expect(JSON.parse(cached)).toMatchObject({ fetchedAt: 1000 });

        const second = new ModelPricing({ userDataPath: path, fetch, now: () => 2000 });
        await second.ensureFresh();
        expect(fetch).toHaveBeenCalledOnce();
        expect(second.source).toBe('cache');
    });

    it('refetches a cache written before the projection gained tiers', async () => {
        const path = await userDataPath();
        await mkdir(join(path, 'usage'), { recursive: true });
        await writeFile(
            join(path, 'usage', 'model-prices.json'),
            JSON.stringify({ fetchedAt: 1000, prices: { 'model-a': [1, 2, null, null, null] } }),
        );
        const fetch = vi.fn(() =>
            Promise.resolve(
                Response.json({ 'model-a': { input_cost_per_token: 3, output_cost_per_token: 4 } }),
            ),
        );
        const pricing = new ModelPricing({ userDataPath: path, fetch, now: () => 2000 });
        await pricing.ensureFresh();

        expect(fetch).toHaveBeenCalledOnce();
        expect(pricing.priceOf('model-a')).toEqual([3, 4, null, null, null]);
    });

    it('falls back to the bundled snapshot when the refresh fails', async () => {
        const fetch = vi.fn(() => Promise.resolve(new Response('nope', { status: 500 })));
        const pricing = new ModelPricing({ userDataPath: await userDataPath(), fetch });
        await pricing.ensureFresh();

        expect(pricing.source).toBe('bundled');
        expect(pricing.priceOf('claude-sonnet-4-5')).toBeDefined();
    });
});

describe('cache rewrite estimates', () => {
    it('charges the cache-write rate the lifetime selects, falling back to input', () => {
        expect(cacheWritePrice([1, 2, 0.1, 1.25, 2], 60)).toBe(2);
        expect(cacheWritePrice([1, 2, 0.1, 1.25, 2], 5)).toBe(1.25);
        expect(cacheWritePrice([1, 2, 0.1, 1.25, null], 60)).toBe(1.25);
        expect(cacheWritePrice([1, 2, 0.1, null, null], 30)).toBe(1);
    });

    it('prices a context from the bundled list, ignoring a bracketed variant', () => {
        const hour = estimateCacheRewriteUsd(100_000, 'claude-opus-5-5[1m]', 60);
        expect(hour).toBeCloseTo(0.8);
        expect(estimateCacheRewriteUsd(100_000, 'claude-opus-5-5', 5)).toBeCloseTo(0.5);
        expect(estimateCacheRewriteUsd(100_000, 'fake-model', 60)).toBeUndefined();
        expect(estimateCacheRewriteUsd(0, 'claude-opus-5-5', 60)).toBeUndefined();
    });

    it('derives idle compaction thresholds from model cache read, write, and output ratios', () => {
        // Claude 1h cache (2x write, 0.05x-0.1x read, 5x output) breaks even around 72k-74k -> 80k.
        expect(estimateIdleCompactionMinTokens('claude', 'claude-opus-5-5[1m]', 60)).toBe(80_000);
        expect(estimateIdleCompactionMinTokens('claude', 'claude-sonnet-4-6', 60)).toBe(80_000);
        // Grok models vary by cache-read and output ratios: 4.20 -> 80k, 4.5 -> 90k, 4.6/4.7 -> 100k.
        expect(estimateIdleCompactionMinTokens('grok', 'grok-4.20', 60)).toBe(80_000);
        expect(estimateIdleCompactionMinTokens('grok', 'grok-4.5', 60)).toBe(90_000);
        expect(estimateIdleCompactionMinTokens('grok', 'grok-4.7', 60)).toBe(100_000);
        // Antigravity retains its 150k empirical return-rate floor when breakeven is lower.
        expect(estimateIdleCompactionMinTokens('antigravity', 'gemini-4-neon', 60)).toBe(150_000);
        expect(estimateIdleCompactionMinTokens('antigravity', 'gemini-2.5-pro', 60)).toBe(150_000);
        // High output-to-write ratio pushes breakeven above the 150k floor (12x output, 0.1x read -> 170k).
        expect(idleCompactionBreakevenTokens([1, 12, 0.1, null, null], 60)).toBe(170_000);
        // Models with no cache discount never break even (`null`).
        expect(idleCompactionBreakevenTokens([1, 5, null, null, null], 60)).toBeNull();
        expect(idleCompactionBreakevenTokens([1, 5, 1, null, null], 60)).toBeNull();
        expect(
            estimateIdleCompactionMinTokens(
                'antigravity',
                'gemini-2.5-computer-use-preview-10-2025',
                60,
            ),
        ).toBeNull();
        // Unpriced models and providers without idle compaction return undefined (fallback / unused).
        expect(estimateIdleCompactionMinTokens('claude', 'fake-model', 60)).toBeUndefined();
        expect(estimateIdleCompactionMinTokens('codex', 'gpt-5-codex', 60)).toBeUndefined();
    });

    it('prices an Antigravity response by its Gemini family from the bundled list', () => {
        const inputOnly = {
            input: 1_000_000,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            cacheWrite1h: 0,
            reasoning: 0,
        };
        // `agy` reports a serving variant (`-n`) the price list does not name.
        expect(estimateResponseUsd(inputOnly, 'gemini-3.8-flash-n')).toBeGreaterThan(0);
        // Gemini 4, Helium, Orchestrator, and versionless display slugs resolve via `gemini/` and aliases.
        for (const model of [
            'gemini-4-neon',
            'gemini-4-neon-b',
            'gemini-helium',
            'gemini-helium-low',
            'gemini-helium-tiered-xhigh',
            'gemini-4-helium',
            'gemini-flash-worker-agy',
            'gemini-pro-orchestrator-neon',
            'gemini-pro-orchestrator',
            'gemini-neon-high',
        ]) {
            expect(estimateResponseUsd(inputOnly, model), model).toBeGreaterThan(0);
        }
        const heliumUsd = estimateResponseUsd(inputOnly, 'gemini-helium');
        expect(estimateResponseUsd(inputOnly, 'gemini-4-helium')).toBe(heliumUsd);
        expect(estimateResponseUsd(inputOnly, 'gemini-flash-worker-agy')).toBe(heliumUsd);
    });

    it('resolves known aliases and rounds per-1M unit prices cleanly', () => {
        expect(resolveModelAlias('gemini-pro-orchestrator')).toBe('gemini-4-carbon');
        expect(resolveModelAlias('gemini-pro-orchestrator-neon')).toBe('gemini-4-neon');
        expect(resolveModelAlias('gemini-flash-worker-agy')).toBe('gemini-helium');
        expect(resolveModelAlias('gemini-4-helium')).toBe('gemini-helium');
        expect(resolveModelAlias('gemini-4-helium[1m]')).toBe('gemini-helium');
        expect(resolveModelAlias('gemini-helium')).toBeUndefined();
        expect(resolveModelAlias('claude-sonnet-4-5')).toBeUndefined();

        expect(modelUnitPrice([4e-6, 20e-6, 2e-7, null, null])).toEqual({
            inputPerMillionUsd: 4,
            outputPerMillionUsd: 20,
            cacheReadPerMillionUsd: 0.2,
        });
        expect(modelUnitPrice([1.5e-6, 7.5e-6, 7.5e-8, 1.25e-6, 2e-6])).toEqual({
            inputPerMillionUsd: 1.5,
            outputPerMillionUsd: 7.5,
            cacheReadPerMillionUsd: 0.075,
            cacheWritePerMillionUsd: 1.25,
            cacheWrite1hPerMillionUsd: 2,
        });
    });
});
