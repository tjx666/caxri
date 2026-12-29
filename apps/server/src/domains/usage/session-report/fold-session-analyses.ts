import type {
    AgentProvider,
    SessionUsageCacheBreak,
    SessionUsageCachePoint,
    SessionUsageLoop,
    SessionUsageModelRow,
    SessionUsageReport,
    UsageCacheTtl,
} from '@caxri/protocol';
import { agentProviderIds, sessionUsageContextBucketIds } from '@caxri/protocol';

import { modelUnitPrice, resolveModelAlias } from '../pricing';
import type { ModelPriceLookup } from '../summary';
import { emptyTokenBreakdown } from '../summary';
import {
    analyzeSessionCacheBreaks,
    createEmptyContextBuckets,
    mergeCacheTtl,
} from './cache-breaks';
import type { ConversationAnalysis } from './types';
import { DIRECT_WAIT_TOOLS } from './types';

const MAX_MODELS = 100;
const MAX_LOOPS = 120;
const MAX_TOOLS = 50;
const MAX_SKILLS = 50;
const MAX_TIMELINE_POINTS = 300;
const MAX_BREAKS = 50;

export interface ModelAccumulator {
    model: string;
    provider: AgentProvider;
    tokens: ReturnType<typeof emptyTokenBreakdown>;
    costUsd: number;
    cacheSavingsUsd: number;
    isPriced: boolean;
    requests: number;
    tpsOutputTokens: number;
    tpsDurationMs: number;
    peakTps: number;
    tpsSamples: number;
    ttftSamples: number[];
    longContextTokens: number;
    priorityTokens: number;
    cacheTtl?: UsageCacheTtl;
}

export function ensureModelAccumulator(
    map: Map<string, ModelAccumulator>,
    provider: AgentProvider,
    model: string,
): ModelAccumulator {
    const key = `${provider}:${model}`;
    let row = map.get(key);
    if (!row) {
        row = {
            model,
            provider,
            tokens: emptyTokenBreakdown(),
            costUsd: 0,
            cacheSavingsUsd: 0,
            isPriced: false,
            requests: 0,
            tpsOutputTokens: 0,
            tpsDurationMs: 0,
            peakTps: 0,
            tpsSamples: 0,
            ttftSamples: [],
            longContextTokens: 0,
            priorityTokens: 0,
        };
        map.set(key, row);
    }
    return row;
}

function median(values: readonly number[]): number | undefined {
    if (values.length === 0) return undefined;
    const sorted = values.toSorted((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function average(values: readonly number[]): number | undefined {
    if (values.length === 0) return undefined;
    return values.reduce((sum, item) => sum + item, 0) / values.length;
}

export interface FoldedConversationAnalyses {
    firstActivityAt?: number;
    lastActivityAt?: number;
    generationMs?: number;
    totalLoops: number;
    totalSteps: number;
    avgStepsPerLoop: number;
    avgLoopMs: number;
    longestLoop?: SessionUsageLoop;
    costliestLoop?: SessionUsageLoop;
    loops: SessionUsageLoop[];
    isLoopsTruncated: boolean;
    isPerRequestCacheAvailable: boolean;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    cacheInputTokens: number;
    cacheMisses: number;
    cacheCompactions: number;
    cacheMissTokens: number;
    cacheMissUsd: number;
    cacheTtlMinutes?: number;
    cacheTtl?: UsageCacheTtl;
    isCacheHistoryTruncated: boolean;
    peakContextTokens: number;
    gte180kCalls: number;
    gte200kCalls: number;
    contextBuckets: SessionUsageReport['cache']['contextBuckets'];
    points: SessionUsageCachePoint[];
    breaks: SessionUsageCacheBreak[];
    tools: SessionUsageReport['tools'];
    providersWithoutTtft: AgentProvider[];
    providersWithoutTps: AgentProvider[];
    providersWithoutPerRequestCache: AgentProvider[];
}

/**
 * Folds per-conversation detailed transcript analyses (loops, TPS/TTFT samples, cache-break timelines, context-size
 * buckets, tool/skill aggregates, and output byte stats) into unified chronological structures while keeping break
 * indices and loop references aligned across interleaved conversations.
 */
export function foldConversationAnalyses(input: {
    entries: ReadonlyArray<{ row: { provider: AgentProvider; agentSessionId: string } }>;
    analyses: ReadonlyMap<string, ConversationAnalysis>;
    modelMap: Map<string, ModelAccumulator>;
    priceOf: ModelPriceLookup;
    initialFirstActivityAt?: number;
    initialLastActivityAt?: number;
}): FoldedConversationAnalyses {
    let firstActivityAt = input.initialFirstActivityAt;
    let lastActivityAt = input.initialLastActivityAt;
    const allLoops: Array<SessionUsageLoop & { slot: number }> = [];
    const allPoints: SessionUsageCachePoint[] = [];
    const allBreaks: Array<{ point: SessionUsageCachePoint; item: SessionUsageCacheBreak }> = [];
    const mergedContextBuckets = createEmptyContextBuckets();
    const providerDefaultTtls = new Map<AgentProvider, UsageCacheTtl>();
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let cacheInputTokens = 0;
    let cacheMisses = 0;
    let cacheCompactions = 0;
    let cacheMissTokens = 0;
    let cacheMissUsd = 0;
    let cacheTtlMinutes: number | undefined;
    let cacheTtl: UsageCacheTtl | undefined;
    let isCacheHistoryTruncated = false;
    let peakContextTokens = 0;
    let gte180kCalls = 0;
    let gte200kCalls = 0;
    let isPerRequestCacheAvailable = false;

    const toolTotals = new Map<
        string,
        { count: number; failedCount: number; outputBytes: number; largeOutputCount: number }
    >();
    const skillTotals = new Map<string, number>();
    let largestOutput: SessionUsageReport['tools']['largestOutput'];
    let isToolDataAvailable = false;
    let isOutputBytesAvailable = false;
    let totalGenerationMs = 0;
    let hasGenerationMs = false;

    const providersWithoutTtft = new Set<AgentProvider>();
    const providersWithoutTps = new Set<AgentProvider>();
    const providersWithoutPerRequestCache = new Set<AgentProvider>();

    for (const { row } of input.entries) {
        const analysis = input.analyses.get(`${row.provider}:${row.agentSessionId}`);
        if (!analysis) continue;
        if (!analysis.isTtftAvailable) providersWithoutTtft.add(row.provider);
        if (!analysis.isTpsAvailable) providersWithoutTps.add(row.provider);
        if (!analysis.isPerRequestCacheAvailable) providersWithoutPerRequestCache.add(row.provider);
        if (analysis.defaultCacheTtl) {
            const merged = mergeCacheTtl(
                providerDefaultTtls.get(row.provider),
                analysis.defaultCacheTtl,
            );
            if (merged) providerDefaultTtls.set(row.provider, merged);
        }

        peakContextTokens = Math.max(peakContextTokens, analysis.peakContextTokens);
        const loopOffset = allLoops.length;
        for (const loop of analysis.loops) {
            allLoops.push({
                slot: allLoops.length,
                index: allLoops.length + 1,
                startedAt: loop.startedAt,
                endedAt: loop.endedAt,
                durationMs: Math.round(loop.durationMs),
                steps: loop.steps,
                toolCalls: loop.toolCalls,
                tokens: Math.round(loop.tokens),
                costUsd: loop.costUsd,
                ...(loop.model && { model: loop.model }),
                provider: row.provider,
            });
            if (loop.startedAt > 0)
                firstActivityAt =
                    firstActivityAt === undefined
                        ? loop.startedAt
                        : Math.min(firstActivityAt, loop.startedAt);
            if (loop.endedAt > 0)
                lastActivityAt =
                    lastActivityAt === undefined
                        ? loop.endedAt
                        : Math.max(lastActivityAt, loop.endedAt);
        }

        for (const request of analysis.requests) {
            ensureModelAccumulator(input.modelMap, row.provider, request.model).requests += 1;
        }
        const recordModelTiming = (timing: (typeof analysis.timings)[number]): number => {
            if (timing.durationMs <= 0 || timing.outputTokens <= 0) return 0;
            const modelRow = ensureModelAccumulator(input.modelMap, row.provider, timing.model);
            modelRow.tpsOutputTokens += timing.outputTokens;
            modelRow.tpsDurationMs += timing.durationMs;
            modelRow.tpsSamples += 1;
            const sampleTps = timing.outputTokens / (timing.durationMs / 1000);
            modelRow.peakTps = Math.max(modelRow.peakTps, sampleTps);
            return timing.durationMs;
        };
        for (const timing of analysis.timings) {
            const addedMs = recordModelTiming(timing);
            if (addedMs > 0) {
                totalGenerationMs += addedMs;
                hasGenerationMs = true;
            }
        }
        for (const [modelName, samples] of analysis.ttftByModel) {
            ensureModelAccumulator(input.modelMap, row.provider, modelName).ttftSamples.push(
                ...samples,
            );
        }

        if (analysis.isPerRequestCacheAvailable && analysis.requests.length > 0) {
            isPerRequestCacheAvailable = true;
            const cacheResult = analyzeSessionCacheBreaks(
                row.provider,
                analysis.requests,
                input.priceOf,
                loopOffset,
                analysis.defaultCacheTtl,
            );
            cacheReadTokens += cacheResult.readTokens;
            cacheWriteTokens += cacheResult.writeTokens;
            cacheInputTokens += cacheResult.inputTokens;
            cacheMisses += cacheResult.misses;
            cacheCompactions += Math.max(cacheResult.compactions, analysis.compactions);
            cacheMissTokens += cacheResult.missTokens;
            cacheMissUsd += cacheResult.missUsd;
            if (cacheResult.ttlMinutes !== undefined) cacheTtlMinutes = cacheResult.ttlMinutes;
            cacheTtl = mergeCacheTtl(cacheTtl, cacheResult.cacheTtl);
            for (const [modelName, modelTtl] of cacheResult.modelCacheTtls) {
                const target = ensureModelAccumulator(input.modelMap, row.provider, modelName);
                target.cacheTtl = mergeCacheTtl(target.cacheTtl, modelTtl);
            }
            isCacheHistoryTruncated ||= cacheResult.isHistoryTruncated;
            peakContextTokens = Math.max(peakContextTokens, cacheResult.peakContextTokens);
            gte180kCalls += cacheResult.gte180kCalls;
            gte200kCalls += cacheResult.gte200kCalls;
            for (const bucket of cacheResult.contextBuckets) {
                const target = mergedContextBuckets.get(bucket.bucket)!;
                target.calls += bucket.calls;
                target.inputTokens += bucket.inputTokens;
            }
            allPoints.push(...cacheResult.points);
            for (const item of cacheResult.breaks) {
                const point = cacheResult.points.at(item.index);
                if (point) allBreaks.push({ point, item });
            }
        } else {
            cacheCompactions += analysis.compactions;
            cacheTtl = mergeCacheTtl(cacheTtl, analysis.defaultCacheTtl);
        }

        if (analysis.isToolDataAvailable) isToolDataAvailable = true;
        if (analysis.isOutputBytesAvailable) isOutputBytesAvailable = true;
        for (const [name, aggregate] of analysis.tools) {
            const target = toolTotals.get(name) ?? {
                count: 0,
                failedCount: 0,
                outputBytes: 0,
                largeOutputCount: 0,
            };
            target.count += aggregate.count;
            target.failedCount += aggregate.failedCount;
            target.outputBytes += aggregate.outputBytes;
            target.largeOutputCount += aggregate.largeOutputCount;
            toolTotals.set(name, target);
        }
        if (
            analysis.largestOutput &&
            (!largestOutput || analysis.largestOutput.outputBytes > largestOutput.outputBytes)
        ) {
            largestOutput = { ...analysis.largestOutput, provider: row.provider };
        }
        for (const [slug, count] of analysis.skills)
            skillTotals.set(slug, (skillTotals.get(slug) ?? 0) + count);
    }

    for (const modelRow of input.modelMap.values()) {
        modelRow.cacheTtl ??= providerDefaultTtls.get(modelRow.provider);
    }

    allLoops.sort((a, b) => a.startedAt - b.startedAt);
    const slotToLoopIndex = new Map<number, number>();
    const numberedLoops: SessionUsageLoop[] = allLoops.map(({ slot, ...loop }, index_) => {
        const index = index_ + 1;
        slotToLoopIndex.set(slot, index);
        return { ...loop, index };
    });
    const remapLoopIndex = (index: number | undefined) =>
        index === undefined ? undefined : slotToLoopIndex.get(index - 1);
    const totalLoops = numberedLoops.length;
    const totalSteps = numberedLoops.reduce((sum, loop) => sum + loop.steps, 0);
    const longestLoop = numberedLoops.reduce<SessionUsageLoop | undefined>(
        (best, loop) => (!best || loop.durationMs > best.durationMs ? loop : best),
        undefined,
    );
    const costliestLoop = numberedLoops.reduce<SessionUsageLoop | undefined>(
        (best, loop) => (!best || loop.costUsd > best.costUsd ? loop : best),
        undefined,
    );
    const isLoopsTruncated = numberedLoops.length > MAX_LOOPS;
    const visibleLoops = isLoopsTruncated ? numberedLoops.slice(-MAX_LOOPS) : numberedLoops;

    const remappedPoints = allPoints
        .map((point) => {
            const loopIndex = remapLoopIndex(point.loopIndex);
            return loopIndex === undefined
                ? { raw: point, remapped: point }
                : { raw: point, remapped: { ...point, loopIndex } };
        })
        .toSorted((a, b) => a.remapped.at - b.remapped.at);
    const pointSliceStart = Math.max(0, remappedPoints.length - MAX_TIMELINE_POINTS);
    const visiblePairs =
        pointSliceStart > 0 ? remappedPoints.slice(pointSliceStart) : remappedPoints;
    const visiblePoints = visiblePairs.map((pair) => pair.remapped);
    const visibleIndexByRaw = new Map(visiblePairs.map((pair, index) => [pair.raw, index]));
    const visibleBreaks = allBreaks
        .flatMap(({ point, item }) => {
            const index = visibleIndexByRaw.get(point);
            if (index === undefined) return [];
            const loopIndex = remapLoopIndex(item.loopIndex);
            return [{ ...item, index, ...(loopIndex !== undefined && { loopIndex }) }];
        })
        .toSorted((a, b) => a.at - b.at)
        .slice(-MAX_BREAKS);
    if (pointSliceStart > 0 || allBreaks.length > visibleBreaks.length)
        isCacheHistoryTruncated = true;

    const toolRows = toolTotals
        .entries()
        .map(([name, aggregate]) => ({
            name,
            ...aggregate,
            isDirectWait: DIRECT_WAIT_TOOLS.has(name),
        }))
        .toArray()
        .toSorted((a, b) => b.count - a.count || b.outputBytes - a.outputBytes);

    return {
        ...(firstActivityAt !== undefined && { firstActivityAt }),
        ...(lastActivityAt !== undefined && { lastActivityAt }),
        ...(hasGenerationMs && { generationMs: Math.round(totalGenerationMs) }),
        totalLoops,
        totalSteps,
        avgStepsPerLoop: totalLoops > 0 ? totalSteps / totalLoops : 0,
        avgLoopMs:
            totalLoops > 0
                ? Math.round(
                      numberedLoops.reduce((sum, loop) => sum + loop.durationMs, 0) / totalLoops,
                  )
                : 0,
        ...(longestLoop && { longestLoop }),
        ...(costliestLoop && { costliestLoop }),
        loops: visibleLoops,
        isLoopsTruncated,
        isPerRequestCacheAvailable,
        cacheReadTokens,
        cacheWriteTokens,
        cacheInputTokens,
        cacheMisses,
        cacheCompactions,
        cacheMissTokens,
        cacheMissUsd,
        ...(cacheTtlMinutes !== undefined && { cacheTtlMinutes }),
        ...(cacheTtl && { cacheTtl }),
        isCacheHistoryTruncated,
        peakContextTokens,
        gte180kCalls,
        gte200kCalls,
        contextBuckets: sessionUsageContextBucketIds.map((id) => mergedContextBuckets.get(id)!),
        points: visiblePoints,
        breaks: visibleBreaks,
        tools: {
            isAvailable: isToolDataAvailable,
            isOutputBytesAvailable,
            totalCalls: toolRows.reduce((sum, item) => sum + item.count, 0),
            failedCalls: toolRows.reduce((sum, item) => sum + item.failedCount, 0),
            uniqueTools: toolRows.length,
            totalOutputBytes: toolRows.reduce((sum, item) => sum + item.outputBytes, 0),
            largeOutputCalls: toolRows.reduce((sum, item) => sum + item.largeOutputCount, 0),
            directWaitCalls: toolRows
                .filter((item) => item.isDirectWait)
                .reduce((sum, item) => sum + item.count, 0),
            ...(largestOutput && { largestOutput }),
            tools: toolRows.slice(0, MAX_TOOLS),
            skills: skillTotals
                .entries()
                .map(([name, count]) => ({ name, count }))
                .toArray()
                .toSorted((a, b) => b.count - a.count || a.name.localeCompare(b.name))
                .slice(0, MAX_SKILLS),
        },
        providersWithoutTtft: agentProviderIds.filter((p) => providersWithoutTtft.has(p)),
        providersWithoutTps: agentProviderIds.filter((p) => providersWithoutTps.has(p)),
        providersWithoutPerRequestCache: agentProviderIds.filter((p) =>
            providersWithoutPerRequestCache.has(p),
        ),
    };
}

export function buildModelRows(
    map: Map<string, ModelAccumulator>,
    priceOf: ModelPriceLookup,
): SessionUsageModelRow[] {
    return map
        .values()
        .filter((row) => row.tokens.total > 0)
        .map((row) => {
            const tps =
                row.tpsDurationMs > 0
                    ? row.tpsOutputTokens / (row.tpsDurationMs / 1000)
                    : undefined;
            const validTtftSamples = row.ttftSamples.filter(
                (sample) => Number.isFinite(sample) && sample > 0,
            );
            const avgTtftMs = average(validTtftSamples);
            const p50TtftMs = median(validTtftSamples);
            const resolvedModel = resolveModelAlias(row.model);
            const price = priceOf(row.model);
            const unitPrice = price ? modelUnitPrice(price) : undefined;
            return {
                model: row.model,
                ...(resolvedModel && { resolvedModel }),
                ...(unitPrice && { unitPrice }),
                ...(row.cacheTtl && { cacheTtl: row.cacheTtl }),
                provider: row.provider,
                tokens: row.tokens,
                costUsd: row.costUsd,
                cacheSavingsUsd: row.cacheSavingsUsd,
                isPriced: row.isPriced,
                requests: row.requests,
                ...(tps !== undefined && tps > 0 && { tps }),
                ...(row.peakTps > 0 && { peakTps: row.peakTps }),
                tpsSamples: row.tpsSamples,
                ...(avgTtftMs !== undefined && { avgTtftMs }),
                ...(p50TtftMs !== undefined && { p50TtftMs }),
                ttftSamples: validTtftSamples.length,
                generationMs: Math.round(row.tpsDurationMs),
                longContextTokens: row.longContextTokens,
                priorityTokens: row.priorityTokens,
            };
        })
        .toArray()
        .toSorted((a, b) => b.costUsd - a.costUsd || b.tokens.total - a.tokens.total)
        .slice(0, MAX_MODELS);
}
