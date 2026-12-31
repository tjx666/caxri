import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { atomicWriteFile } from '@caxri/system';
import { z } from 'zod';

import type { ModelPrice } from './rates';
import {
    bundledModelPrices,
    findModelPrice,
    modelPriceSchema,
    projectLiteLlmPrices,
} from './rates';

/**
 * LiteLLM's community-maintained price list, the same source ccusage uses. Prices are public API list prices, so a cost
 * computed from them is an estimate of what the tokens would cost on the API, not what a subscription plan charged.
 */
export const MODEL_PRICES_URL =
    'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const REFRESH_INTERVAL_MS = 24 * 3_600_000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_PRICE_LIST_BYTES = 16 * 1024 * 1024;

/**
 * Bumped whenever the cached projection gains a field, so a stale cache refetches instead of pricing without it.
 */
const PRICE_CACHE_VERSION = 3;
const cachedPricesSchema = z.object({
    version: z.literal(PRICE_CACHE_VERSION),
    fetchedAt: z.number().int().nonnegative(),
    prices: z.record(z.string(), modelPriceSchema),
});

export type PricingSource = 'remote' | 'cache' | 'bundled';

/**
 * Reads a response body only up to `maxBytes`, cancelling the stream once it is exceeded, so an oversized or endless
 * body never lands in memory whole.
 */
async function readBoundedText(response: Response, maxBytes: number): Promise<string | undefined> {
    if (Number(response.headers.get('content-length') ?? 0) > maxBytes) {
        await response.body?.cancel();
        return undefined;
    }
    if (!response.body) return '';
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of response.body) {
        total += chunk.byteLength;
        if (total > maxBytes) {
            // Returning from the loop cancels the stream through its async iterator.
            return undefined;
        }
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

/**
 * The price-list fetch used under E2E and Acceptance (`CAXRI_E2E=1`): it fails at once so pricing serves the bundled
 * snapshot and those runs never contact the network, like the provider-status and update checks.
 */
export const offlinePriceListFetch: typeof fetch = () =>
    Promise.reject(new Error('The price list is not fetched in E2E runs'));

interface ModelPricingOptions {
    userDataPath: string;
    fetch?: typeof fetch;
    now?: () => number;
}

/**
 * Resolves model prices from, in order: a fresh on-disk copy of the LiteLLM list, a network refresh, a stale on-disk
 * copy, and finally the snapshot bundled with this build. A refresh failure never fails a report.
 */
export class ModelPricing {
    private prices: Record<string, ModelPrice> = bundledModelPrices;
    private resolved = new Map<string, ModelPrice | null>();
    private loading?: Promise<void>;
    private loadedAt?: number;
    source: PricingSource = 'bundled';
    updatedAt?: number;

    constructor(private readonly options: ModelPricingOptions) {}

    private get cachePath(): string {
        return join(this.options.userDataPath, 'usage', 'model-prices.json');
    }

    private now(): number {
        return this.options.now?.() ?? Date.now();
    }

    private use(prices: Record<string, ModelPrice>, source: PricingSource, updatedAt?: number) {
        this.prices = { ...bundledModelPrices, ...prices };
        this.resolved = new Map();
        this.source = source;
        this.updatedAt = updatedAt;
    }

    private async loadOnce(): Promise<void> {
        try {
            await this.load();
        } finally {
            this.loading = undefined;
        }
    }

    private async load(): Promise<void> {
        const cached = await this.readCache();
        if (cached && this.now() - cached.fetchedAt < REFRESH_INTERVAL_MS) {
            this.use(cached.prices, 'cache', cached.fetchedAt);
            this.loadedAt = cached.fetchedAt;
            return;
        }
        const fetched = await this.fetchRemote();
        if (fetched) {
            const fetchedAt = this.now();
            this.use(fetched, 'remote', fetchedAt);
            await this.writeCache({ fetchedAt, prices: fetched });
        } else if (cached) {
            this.use(cached.prices, 'cache', cached.fetchedAt);
        }
        // A failed refresh is retried on the next interval rather than on every report.
        this.loadedAt = this.now();
    }

    private async readCache(): Promise<z.infer<typeof cachedPricesSchema> | undefined> {
        try {
            const parsed = cachedPricesSchema.safeParse(
                JSON.parse(await readFile(this.cachePath, 'utf8')),
            );
            return parsed.success ? parsed.data : undefined;
        } catch {
            return undefined;
        }
    }

    private async writeCache(value: {
        fetchedAt: number;
        prices: Record<string, ModelPrice>;
    }): Promise<void> {
        try {
            // Rebuildable cache: skip fsync so a refresh never stalls on disk flushes; a crash just refetches.
            await atomicWriteFile(
                this.cachePath,
                JSON.stringify({ version: PRICE_CACHE_VERSION, ...value }),
                { durability: 'none' },
            );
        } catch {
            // The in-memory copy still serves this process; the next start refetches.
        }
    }

    private async fetchRemote(): Promise<Record<string, ModelPrice> | undefined> {
        try {
            const response = await (this.options.fetch ?? fetch)(MODEL_PRICES_URL, {
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
            if (!response.ok) return;
            const text = await readBoundedText(response, MAX_PRICE_LIST_BYTES);
            if (text === undefined) return;
            const prices = projectLiteLlmPrices(JSON.parse(text));
            return Object.keys(prices).length > 0 ? prices : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * Settles once prices are as fresh as possible; concurrent reports share one refresh.
     */
    async ensureFresh(): Promise<void> {
        if (this.loadedAt !== undefined && this.now() - this.loadedAt < REFRESH_INTERVAL_MS) return;
        this.loading ??= this.loadOnce();
        await this.loading;
    }

    priceOf(model: string): ModelPrice | undefined {
        const cached = this.resolved.get(model);
        if (cached !== undefined) return cached ?? undefined;
        const price = findModelPrice(this.prices, model);
        this.resolved.set(model, price ?? null);
        return price;
    }
}
