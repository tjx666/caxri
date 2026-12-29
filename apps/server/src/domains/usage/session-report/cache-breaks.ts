import type {
    AgentProvider,
    SessionUsageCacheBreak,
    SessionUsageCacheBreakKind,
    SessionUsageCachePoint,
    SessionUsageContextBucket,
    SessionUsageContextBucketId,
    UsageCacheTtl,
} from '@caxri/protocol';
import { sessionUsageContextBucketIds } from '@caxri/protocol';

import { cacheWritePrice, ratesFor, resolveModelAlias } from '../pricing';
import type { ModelPriceLookup } from '../summary';
import type { ConversationRequestSample } from './types';

/**
 * Matches Claude Code's own status-line rule and `analyzeContextCache` in Desktop Agent Context: a request misses when
 * it reads markedly less of the previous prompt than that prompt held.
 */
const MISS_MIN_SHARE = 0.05;
const MISS_MIN_TOKENS = 2_000;
const MAX_TIMELINE_POINTS = 300;
const MAX_BREAKS = 50;

export function contextBucketFor(promptTokens: number): SessionUsageContextBucketId {
    if (promptTokens < 32_000) return 'lt_32k';
    if (promptTokens < 64_000) return '32k_64k';
    if (promptTokens < 128_000) return '64k_128k';
    if (promptTokens < 192_000) return '128k_192k';
    return 'gte_192k';
}

function promptTokensOf(request: ConversationRequestSample): number {
    return request.input + request.cacheRead + request.cacheWrite;
}

function serviceTierMultiplier(
    price: ReturnType<ModelPriceLookup>,
    tier: ConversationRequestSample['serviceTier'],
): number {
    if (!tier || price?.length !== 6) return 1;
    return price[5].serviceTiers?.[tier] ?? 1;
}

function estimateRewriteUsd(
    request: ConversationRequestSample,
    lostTokens: number,
    ttlMinutes: number | undefined,
    priceOf: ModelPriceLookup,
): { rewritten: number; rewriteUsd: number | undefined } {
    const cleanModel = request.model.replace(/\[[^\]]*\]$/u, '');
    const price = priceOf(cleanModel);
    if (request.cacheWrite > 0) {
        const rewritten = request.cacheWrite;
        const rate = price ? cacheWritePrice(price, ttlMinutes ?? 5) : undefined;
        return {
            rewritten,
            rewriteUsd:
                rate === undefined
                    ? undefined
                    : rewritten * rate * serviceTierMultiplier(price, request.serviceTier),
        };
    }
    // Providers such as Antigravity and Codex often report cache drops as uncached `input` rather than `cacheWrite`.
    const rewritten = Math.min(Math.max(0, lostTokens), request.input);
    const inputRate = price ? ratesFor(price, request.contextFloorK ?? 0)[0] : undefined;
    return {
        rewritten,
        rewriteUsd:
            inputRate === undefined
                ? undefined
                : rewritten * inputRate * serviceTierMultiplier(price, request.serviceTier),
    };
}

export interface SessionCacheBreakResult {
    points: SessionUsageCachePoint[];
    breaks: SessionUsageCacheBreak[];
    readTokens: number;
    writeTokens: number;
    inputTokens: number;
    misses: number;
    compactions: number;
    missTokens: number;
    missUsd: number;
    ttlMinutes?: number;
    cacheTtl?: UsageCacheTtl;
    modelCacheTtls: Map<string, UsageCacheTtl>;
    isHistoryTruncated: boolean;
    peakContextTokens: number;
    gte180kCalls: number;
    gte200kCalls: number;
    contextBuckets: SessionUsageContextBucket[];
}

/**
 * Merges two cache TTL readings, preferring `exact` provider measurements over `estimated` or `unlimited` defaults
 * while letting newer readings replace older ones of the same precision.
 */
export function mergeCacheTtl(
    current: UsageCacheTtl | undefined,
    next: UsageCacheTtl | undefined,
): UsageCacheTtl | undefined {
    if (!next) return current;
    if (!current) return next;
    if (current.kind === 'exact' && next.kind !== 'exact') return current;
    return next;
}

export function createEmptyContextBuckets(): Map<
    SessionUsageContextBucketId,
    SessionUsageContextBucket
> {
    return new Map(
        sessionUsageContextBucketIds.map((bucket) => [
            bucket,
            { bucket, calls: 0, inputTokens: 0 },
        ]),
    );
}

/**
 * Replays one conversation's ordered per-request usage samples to locate prompt-cache breaks, classify their causes,
 * estimate rewrite weight, and populate request-level context-size distribution buckets. Tracks a per-model baseline
 * and shared context growth inside each compaction epoch so short warm alternations with asymmetric system prompts do
 * not invent false breaks, while multi-step catch-up and early evictions on return are accurately attributed. Running
 * per conversation avoids inventing false breaks at the boundary between two unrelated conversations in one Session.
 */
export function analyzeSessionCacheBreaks(
    provider: AgentProvider,
    requests: readonly ConversationRequestSample[],
    priceOf: ModelPriceLookup,
    loopIndexOffset = 0,
    defaultCacheTtl?: UsageCacheTtl,
): SessionCacheBreakResult {
    const allPoints: SessionUsageCachePoint[] = [];
    const allBreaks: SessionUsageCacheBreak[] = [];
    const buckets = createEmptyContextBuckets();
    const modelCacheTtls = new Map<string, UsageCacheTtl>();
    const lastByModel = new Map<
        string,
        {
            request: ConversationRequestSample;
            prompt: number;
            epoch: number;
            ttlMinutes?: number;
            missedSharedGrowth: number;
        }
    >();
    const defaultTtlMinutes =
        defaultCacheTtl && defaultCacheTtl.kind !== 'unlimited'
            ? defaultCacheTtl.minutes
            : undefined;
    let readTokens = 0;
    let writeTokens = 0;
    let inputTokens = 0;
    let compactions = 0;
    let peakContextTokens = 0;
    let gte180kCalls = 0;
    let gte200kCalls = 0;
    let compactionEpoch = 0;
    let ttlMinutes: number | undefined = defaultTtlMinutes;
    let cacheTtl: UsageCacheTtl | undefined = defaultCacheTtl;
    let previous: ConversationRequestSample | undefined;
    let previousPrompt = 0;

    for (const [index, request] of requests.entries()) {
        const prompt = promptTokensOf(request);
        if (request.afterCompaction) compactionEpoch += 1;
        const loopIndex =
            request.loopLocalIndex === undefined
                ? undefined
                : loopIndexOffset + request.loopLocalIndex + 1;
        readTokens += request.cacheRead;
        writeTokens += request.cacheWrite;
        inputTokens += request.input;
        peakContextTokens = Math.max(peakContextTokens, prompt);
        if (prompt >= 180_000) gte180kCalls += 1;
        if (prompt >= 200_000) gte200kCalls += 1;
        const bucket = buckets.get(contextBucketFor(prompt))!;
        bucket.calls += 1;
        bucket.inputTokens += prompt;

        const requestTtl: UsageCacheTtl | undefined =
            request.cacheTtlMinutes !== undefined
                ? {
                      kind: request.cacheTtlSource ?? 'exact',
                      minutes: request.cacheTtlMinutes,
                  }
                : undefined;
        const previousTtlMinutes = ttlMinutes;
        if (request.cacheTtlMinutes !== undefined) ttlMinutes = request.cacheTtlMinutes;
        if (requestTtl) cacheTtl = mergeCacheTtl(cacheTtl, requestTtl);
        if (request.model) {
            const existing = modelCacheTtls.get(request.model);
            const fallback =
                !existing && defaultCacheTtl && defaultCacheTtl.kind !== 'exact'
                    ? defaultCacheTtl
                    : undefined;
            const merged = mergeCacheTtl(existing, requestTtl ?? fallback);
            if (merged) modelCacheTtls.set(request.model, merged);
        }

        const sameModel = request.model ? lastByModel.get(request.model) : undefined;
        const isModelSwitch = Boolean(
            previous && request.model && previous.model && request.model !== previous.model,
        );
        const hasSameModelBaseline = Boolean(
            sameModel && !request.afterCompaction && sameModel.epoch === compactionEpoch,
        );
        let breakKind: SessionUsageCacheBreakKind | undefined;
        if (previous) {
            const expected = request.afterCompaction
                ? previousPrompt
                : isModelSwitch
                  ? hasSameModelBaseline
                      ? Math.min(
                            prompt,
                            sameModel!.prompt +
                                sameModel!.missedSharedGrowth +
                                Math.max(0, previous.output),
                        )
                      : Math.min(prompt, previousPrompt)
                  : previousPrompt;
            const lost = expected - request.cacheRead;
            if (lost >= MISS_MIN_TOKENS && lost > expected * MISS_MIN_SHARE) {
                const previousIdleMs = Math.max(0, request.at - previous.at);
                const sameModelIdleMs = hasSameModelBaseline
                    ? Math.max(0, request.at - sameModel!.request.at)
                    : previousIdleMs;
                const hasSameModelTtl = hasSameModelBaseline && sameModel!.ttlMinutes !== undefined;
                const expiryTtl = hasSameModelTtl ? sameModel!.ttlMinutes : previousTtlMinutes;
                const rewriteTtl =
                    request.cacheTtlMinutes ??
                    (hasSameModelTtl ? sameModel!.ttlMinutes : ttlMinutes);
                const ownPrefixLostTokens = hasSameModelBaseline
                    ? sameModel!.prompt - request.cacheRead
                    : 0;
                const isOwnPrefixLost =
                    hasSameModelBaseline &&
                    ownPrefixLostTokens >= MISS_MIN_TOKENS &&
                    ownPrefixLostTokens > sameModel!.prompt * MISS_MIN_SHARE;
                const isSameModelTtlExpired =
                    isOwnPrefixLost &&
                    expiryTtl !== undefined &&
                    sameModelIdleMs > expiryTtl * 60_000;
                const isConsecutiveTtlExpired =
                    !isModelSwitch &&
                    expiryTtl !== undefined &&
                    previousIdleMs > expiryTtl * 60_000;
                breakKind = request.afterCompaction
                    ? 'compaction'
                    : isSameModelTtlExpired || isConsecutiveTtlExpired
                      ? 'ttl'
                      : isModelSwitch
                        ? 'model'
                        : 'prefix';
                const idleMs =
                    isSameModelTtlExpired || isModelSwitch ? sameModelIdleMs : previousIdleMs;
                if (breakKind === 'compaction') compactions += 1;
                const { rewritten, rewriteUsd } = estimateRewriteUsd(
                    request,
                    lost,
                    rewriteTtl,
                    priceOf,
                );
                const isModelBreak = breakKind === 'model';
                const fromResolvedModel = isModelBreak
                    ? resolveModelAlias(previous.model)
                    : undefined;
                const toResolvedModel = isModelBreak ? resolveModelAlias(request.model) : undefined;
                allBreaks.push({
                    index,
                    at: request.at,
                    kind: breakKind,
                    expected,
                    kept: request.cacheRead,
                    rewritten,
                    ...(rewriteUsd !== undefined && { rewriteUsd }),
                    idleMs,
                    ...(expiryTtl !== undefined && { ttlMinutes: expiryTtl }),
                    ...(isModelBreak && {
                        fromModel: previous.model,
                        toModel: request.model,
                        ...(fromResolvedModel && { fromResolvedModel }),
                        ...(toResolvedModel && { toResolvedModel }),
                    }),
                    provider,
                    ...(loopIndex !== undefined && { loopIndex }),
                });
            }
        }
        // Accumulate shared context growth onto other models in the current epoch after evaluating the current request
        // so previous.output is never double-counted on the model currently being switched back to.
        if (previous && !request.afterCompaction) {
            const sharedGrowth =
                previous.model === request.model
                    ? Math.max(0, prompt - previousPrompt)
                    : Math.max(0, previous.output);
            if (sharedGrowth > 0) {
                for (const [model, entry] of lastByModel) {
                    if (entry.epoch === compactionEpoch && model !== request.model) {
                        entry.missedSharedGrowth += sharedGrowth;
                    }
                }
            }
        }
        if (request.model) {
            const modelTtlMinutes =
                request.cacheTtlMinutes ??
                (sameModel?.epoch === compactionEpoch ? sameModel.ttlMinutes : undefined) ??
                defaultTtlMinutes;
            lastByModel.set(request.model, {
                request,
                prompt,
                epoch: compactionEpoch,
                missedSharedGrowth: 0,
                ...(modelTtlMinutes !== undefined && { ttlMinutes: modelTtlMinutes }),
            });
        }
        previous = request;
        previousPrompt = prompt;
        allPoints.push({
            at: request.at,
            read: request.cacheRead,
            write: request.cacheWrite,
            input: request.input,
            output: request.output,
            ...(request.model && { model: request.model }),
            provider,
            ...(breakKind && { breakKind }),
            ...(loopIndex !== undefined && { loopIndex }),
        });
    }

    const misses = allBreaks.filter((item) => item.kind !== 'compaction');
    const sliceStart = Math.max(0, allPoints.length - MAX_TIMELINE_POINTS);
    const points = sliceStart > 0 ? allPoints.slice(sliceStart) : allPoints;
    const breaks = allBreaks
        .filter((item) => item.index >= sliceStart)
        .map((item) => ({ ...item, index: item.index - sliceStart }))
        .slice(-MAX_BREAKS);

    return {
        points,
        breaks,
        readTokens,
        writeTokens,
        inputTokens,
        misses: misses.length,
        compactions,
        missTokens: misses.reduce((sum, item) => sum + item.rewritten, 0),
        missUsd: misses.reduce((sum, item) => sum + (item.rewriteUsd ?? 0), 0),
        ...(ttlMinutes !== undefined && { ttlMinutes }),
        ...(cacheTtl && { cacheTtl }),
        modelCacheTtls,
        isHistoryTruncated: sliceStart > 0 || allBreaks.length > breaks.length,
        peakContextTokens,
        gte180kCalls,
        gte200kCalls,
        contextBuckets: sessionUsageContextBucketIds.map((id) => buckets.get(id)!),
    };
}
