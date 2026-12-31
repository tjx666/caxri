import type { AgentChatContextChange, AgentChatContextRequest } from '@caxri/protocol';
import { AgentChatCacheTtlTracker } from '@caxri/protocol';

/**
 * A request counts as a cache miss when it read more than this share of the previous prompt less than that prompt held.
 * Paired with {@link MISS_MIN_TOKENS}, this is the rule Claude Code's own status line applies, so the two never disagree
 * about whether a request missed.
 *
 * @see https://code.claude.com/docs/en/statusline
 */
const MISS_MIN_SHARE = 0.05;
const MISS_MIN_TOKENS = 2_000;

/**
 * How long after the request that missed a change to the prompt's prefix may still be its cause: the Server notices
 * changes from the context read that follows each response, which lands shortly after the response itself.
 */
const CHANGE_ATTRIBUTION_SLACK_MS = 30_000;

/**
 * Why a request rewrote the cache, in classification priority order: `compaction` replaced the conversation by design;
 * `ttl` came after the cache had expired (including a warm model return past its own TTL); `model` switched to another
 * model (cold switch, multi-step catch-up, or early eviction within TTL); `prefix` means something before the new
 * messages changed (tools, system prompt, memory, an edited history) while the cache was still warm.
 */
type CacheBreakKind = 'compaction' | 'model' | 'ttl' | 'prefix';

export interface CacheBreak {
    /**
     * Position in the report's requests.
     */
    index: number;
    at: number;
    kind: CacheBreakKind;
    /**
     * Tokens the previous request's prompt held, which this one could have read from the cache.
     */
    expected: number;
    /**
     * Tokens this request did read from the cache: the prefix that survived.
     */
    kept: number;
    /**
     * Tokens this request wrote to the cache, the price of the break.
     */
    rewritten: number;
    rewriteUsd?: number;
    /**
     * Time since the target model's prior cached request in the same epoch, or since the previous request otherwise.
     */
    idleMs: number;
    ttlMinutes: number;
    fromModel?: string;
    toModel?: string;
    /**
     * Prefix changes the live Chat noticed around this request: the likeliest cause of a `prefix` break.
     */
    changes: AgentChatContextChange[];
}

export interface CacheRequestPoint {
    at: number;
    read: number;
    write: number;
    input: number;
    output: number;
    model?: string;
    breakKind?: CacheBreakKind;
}

export interface CacheAnalysis {
    points: CacheRequestPoint[];
    breaks: CacheBreak[];
    /**
     * Share of all prompt tokens served from the cache.
     */
    hitRate: number;
    readTokens: number;
    writeTokens: number;
    inputTokens: number;
    writeUsd: number;
    /**
     * Breaks that were not compaction: the cache was lost to time, a model switch, or a changed prefix.
     */
    misses: number;
    /**
     * Tokens rewritten by those misses, and their estimated price.
     */
    missTokens: number;
    missUsd: number;
    /**
     * Whether any cache write in the replay has no price, so the dollar totals undercount.
     */
    hasUnpricedWrites: boolean;
    /**
     * Lifetime the latest cache write used.
     */
    ttlMinutes: number;
}

function promptTokens(request: AgentChatContextRequest): number {
    return request.input + request.cacheRead + request.cacheWrite;
}

/**
 * Replays the requests to find where the prompt cache broke and why. Tracks a per-model baseline and shared context
 * growth inside each compaction epoch so short warm alternations with asymmetric system prompts do not invent false
 * breaks, while multi-step catch-up and early evictions on return are accurately attributed.
 */
export function analyzeContextCache(
    requests: readonly AgentChatContextRequest[],
    changes: readonly AgentChatContextChange[],
    fallbackTtlMinutes: number,
): CacheAnalysis {
    const points: CacheRequestPoint[] = [];
    const breaks: CacheBreak[] = [];
    const lastByModel = new Map<
        string,
        {
            request: AgentChatContextRequest;
            prompt: number;
            epoch: number;
            ttlMinutes: number;
            missedSharedGrowth: number;
        }
    >();
    const conversationTracker = new AgentChatCacheTtlTracker(fallbackTtlMinutes);
    const trackerByModel = new Map<string, AgentChatCacheTtlTracker>();
    let compactionEpoch = 0;
    let ttlMinutes = fallbackTtlMinutes;
    let previousPrompt = 0;
    let totals = { read: 0, write: 0, input: 0, writeUsd: 0, isUnpriced: false };
    for (const [index, request] of requests.entries()) {
        const prompt = promptTokens(request);
        if (request.afterCompaction) {
            compactionEpoch += 1;
            conversationTracker.markCompacted();
            for (const tracker of trackerByModel.values()) tracker.markCompacted();
        }
        const previous = index > 0 ? requests[index - 1] : null;
        const sameModel = request.model ? lastByModel.get(request.model) : undefined;
        const isModelSwitch = Boolean(
            previous && request.model && previous.model && request.model !== previous.model,
        );
        const hasSameModelBaseline = Boolean(
            sameModel && !request.afterCompaction && sameModel.epoch === compactionEpoch,
        );
        const effectiveTtl = hasSameModelBaseline ? sameModel!.ttlMinutes : ttlMinutes;
        const found =
            previous &&
            findBreak({
                request,
                prompt,
                previous,
                previousPrompt,
                sameModel: hasSameModelBaseline ? sameModel : undefined,
                index,
                ttlMinutes: effectiveTtl,
                changes,
                isModelSwitch,
            });
        if (found) breaks.push(found);
        const changeBaseline = hasSameModelBaseline ? sameModel!.request : previous;
        const hasNoticedChange = Boolean(
            changeBaseline &&
            changes.some(
                (change) =>
                    change.at > changeBaseline.at &&
                    change.at <= request.at + CHANGE_ATTRIBUTION_SLACK_MS,
            ),
        );
        const observation = {
            at: request.at,
            ...(request.model && { model: request.model }),
            promptTokens: prompt,
            cacheReadTokens: request.cacheRead,
            cacheWriteTokens: request.cacheWrite,
            ...(request.cacheTtlMinutes !== undefined && {
                reportedTtlMinutes: request.cacheTtlMinutes,
            }),
            samePrefix: !hasNoticedChange && !request.afterCompaction,
            canClassifyPause: !request.afterCompaction,
        };
        const conversationReading = conversationTracker.observe({
            ...observation,
            canClassifyPause: !request.afterCompaction && !isModelSwitch,
        });
        let modelReading: ReturnType<AgentChatCacheTtlTracker['observe']>;
        if (request.model) {
            let tracker = trackerByModel.get(request.model);
            if (!tracker) {
                tracker = new AgentChatCacheTtlTracker(conversationReading?.minutes ?? ttlMinutes);
                trackerByModel.set(request.model, tracker);
            }
            modelReading = tracker.observe(observation);
        }
        const resolvedTtl = modelReading?.minutes ?? conversationReading?.minutes;
        if (resolvedTtl !== undefined) ttlMinutes = resolvedTtl;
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
                modelReading?.minutes ??
                request.cacheTtlMinutes ??
                (sameModel?.epoch === compactionEpoch ? sameModel.ttlMinutes : undefined) ??
                ttlMinutes;
            lastByModel.set(request.model, {
                request,
                prompt,
                epoch: compactionEpoch,
                ttlMinutes: modelTtlMinutes,
                missedSharedGrowth: 0,
            });
        }
        previousPrompt = prompt;
        totals = {
            read: totals.read + request.cacheRead,
            write: totals.write + request.cacheWrite,
            input: totals.input + request.input,
            writeUsd: totals.writeUsd + (request.cacheWriteUsd ?? 0),
            isUnpriced:
                totals.isUnpriced ||
                (request.cacheWrite > 0 && request.cacheWriteUsd === undefined),
        };
        points.push({
            at: request.at,
            read: request.cacheRead,
            write: request.cacheWrite,
            input: request.input,
            output: request.output,
            ...(request.model && { model: request.model }),
            ...(found && { breakKind: found.kind }),
        });
    }
    const misses = breaks.filter((item) => item.kind !== 'compaction');
    const prompt = totals.read + totals.write + totals.input;
    return {
        points,
        breaks,
        hitRate: prompt > 0 ? totals.read / prompt : 0,
        readTokens: totals.read,
        writeTokens: totals.write,
        inputTokens: totals.input,
        writeUsd: totals.writeUsd,
        misses: misses.length,
        missTokens: misses.reduce((sum, item) => sum + item.rewritten, 0),
        missUsd: misses.reduce((sum, item) => sum + (item.rewriteUsd ?? 0), 0),
        hasUnpricedWrites: totals.isUnpriced,
        ttlMinutes,
    };
}

interface FindBreakInput {
    request: AgentChatContextRequest;
    prompt: number;
    previous: AgentChatContextRequest;
    previousPrompt: number;
    sameModel:
        | { request: AgentChatContextRequest; prompt: number; missedSharedGrowth: number }
        | undefined;
    index: number;
    ttlMinutes: number;
    changes: readonly AgentChatContextChange[];
    isModelSwitch: boolean;
}

function findBreak({
    request,
    prompt,
    previous,
    previousPrompt,
    sameModel,
    index,
    ttlMinutes,
    changes,
    isModelSwitch,
}: FindBreakInput): CacheBreak | undefined {
    const expected = request.afterCompaction
        ? previousPrompt
        : isModelSwitch
          ? sameModel
              ? Math.min(
                    prompt,
                    sameModel.prompt + sameModel.missedSharedGrowth + Math.max(0, previous.output),
                )
              : Math.min(prompt, previousPrompt)
          : previousPrompt;
    const lost = expected - request.cacheRead;
    if (lost < MISS_MIN_TOKENS || lost <= expected * MISS_MIN_SHARE) return undefined;
    const previousIdleMs = Math.max(0, request.at - previous.at);
    const sameModelIdleMs = sameModel
        ? Math.max(0, request.at - sameModel.request.at)
        : previousIdleMs;
    const ownPrefixLostTokens = sameModel ? sameModel.prompt - request.cacheRead : 0;
    const isOwnPrefixLost = Boolean(
        sameModel &&
        ownPrefixLostTokens >= MISS_MIN_TOKENS &&
        ownPrefixLostTokens > sameModel.prompt * MISS_MIN_SHARE,
    );
    const isSameModelTtlExpired = isOwnPrefixLost && sameModelIdleMs > ttlMinutes * 60_000;
    const isConsecutiveTtlExpired = !isModelSwitch && previousIdleMs > ttlMinutes * 60_000;
    const kind: CacheBreakKind = request.afterCompaction
        ? 'compaction'
        : isSameModelTtlExpired || isConsecutiveTtlExpired
          ? 'ttl'
          : isModelSwitch
            ? 'model'
            : 'prefix';
    const idleMs = isSameModelTtlExpired || isModelSwitch ? sameModelIdleMs : previousIdleMs;
    const changeBaseline = sameModel ? sameModel.request : previous;
    return {
        index,
        at: request.at,
        kind,
        expected,
        kept: request.cacheRead,
        rewritten: request.cacheWrite,
        ...(request.cacheWriteUsd !== undefined && { rewriteUsd: request.cacheWriteUsd }),
        idleMs,
        ttlMinutes,
        ...(kind === 'model' && { fromModel: previous.model, toModel: request.model }),
        changes: changes.filter(
            (change) =>
                change.at > changeBaseline.at &&
                change.at <= request.at + CHANGE_ATTRIBUTION_SLACK_MS,
        ),
    };
}
