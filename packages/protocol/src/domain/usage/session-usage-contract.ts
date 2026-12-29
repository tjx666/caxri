import { z } from 'zod';

import { agentProviderIds } from '../../agent/agents.js';
import { identifierSchema } from '../identifiers.js';
import {
    usageAgentProviderSchema,
    usageCacheTtlSchema,
    usageLimitSchema,
    usageLocalDateSchema,
    usageModelUnitPriceSchema,
    usagePullRequestRowSchema,
    usageTokenBreakdownSchema,
} from './usage-primitives.js';
import { weeklyLimitActivitySchema } from './weekly-limit-activity.js';

const count = z.number().int().nonnegative();
const usd = z.number().nonnegative();
const modelName = z.string().min(1).max(200);
const toolName = z.string().min(1).max(80);
const skillSlug = z.string().min(1).max(80);

export const sessionUsageReportParametersSchema = z.strictObject({
    sessionId: identifierSchema,
    /**
     * IANA zone the Client renders in; local day labels and weekly limit bars use it.
     */
    timeZone: z.string().min(1).max(64),
    /**
     * When true, bypasses the per-Session row freshness throttle and re-checks only this Session's transcripts.
     */
    forceRefresh: z.boolean().optional(),
});
export type SessionUsageReportParameters = z.infer<typeof sessionUsageReportParametersSchema>;

const sessionUsageCostBreakdownSchema = z.object({
    uncachedInputUsd: usd,
    cacheReadUsd: usd,
    cacheWriteUsd: usd,
    outputUsd: usd,
    /**
     * Priced cost of the Session's own Agent conversations (list-price estimate unless a provider reported native
     * cost).
     */
    totalUsd: usd,
    /**
     * Estimated savings from prompt cache reads compared with uncached input rates.
     */
    cacheSavingsUsd: usd,
    /**
     * Estimated cost of cache-miss rewrites (cache write tokens or re-billed uncached input), absent when per-request
     * cache analysis is unavailable.
     */
    cacheMissRewriteUsd: usd.optional(),
    ownCostUsd: usd,
    delegatedCostUsd: usd,
    combinedCostUsd: usd,
    longContextTokens: count,
    priorityTokens: count,
});
export type SessionUsageCostBreakdown = z.infer<typeof sessionUsageCostBreakdownSchema>;

const sessionUsageModelRowSchema = z.object({
    model: modelName,
    resolvedModel: modelName.optional(),
    unitPrice: usageModelUnitPriceSchema.optional(),
    cacheTtl: usageCacheTtlSchema.optional(),
    provider: usageAgentProviderSchema,
    tokens: usageTokenBreakdownSchema,
    costUsd: usd,
    cacheSavingsUsd: usd,
    isPriced: z.boolean(),
    requests: count,
    /**
     * Output tokens per second (weighted by output tokens over measured generation duration, including TTFT).
     */
    tps: z.number().positive().optional(),
    peakTps: z.number().positive().optional(),
    tpsSamples: count,
    avgTtftMs: z.number().nonnegative().optional(),
    p50TtftMs: z.number().nonnegative().optional(),
    ttftSamples: count,
    generationMs: count,
    longContextTokens: count,
    priorityTokens: count,
});
export type SessionUsageModelRow = z.infer<typeof sessionUsageModelRowSchema>;

const sessionUsageLoopSchema = z.object({
    index: z.number().int().positive(),
    startedAt: count,
    endedAt: count,
    durationMs: count,
    steps: count,
    toolCalls: count,
    tokens: count,
    costUsd: usd,
    model: modelName.optional(),
    provider: usageAgentProviderSchema,
});
export type SessionUsageLoop = z.infer<typeof sessionUsageLoopSchema>;

const sessionUsageExecutionSchema = z.object({
    firstActivityAt: count.optional(),
    lastActivityAt: count.optional(),
    wallMs: count,
    activeMs: count,
    /**
     * Sum of measured model response durations when at least one provider recorded generation timing.
     */
    generationMs: count.optional(),
    totalLoops: count,
    totalSteps: count,
    avgStepsPerLoop: z.number().nonnegative(),
    avgLoopMs: count,
    longestLoop: sessionUsageLoopSchema.optional(),
    costliestLoop: sessionUsageLoopSchema.optional(),
    loops: z.array(sessionUsageLoopSchema).max(120),
    isLoopsTruncated: z.boolean(),
});

export const sessionUsageContextBucketIds = [
    'lt_32k',
    '32k_64k',
    '64k_128k',
    '128k_192k',
    'gte_192k',
] as const;
const sessionUsageContextBucketIdSchema = z.enum(sessionUsageContextBucketIds);
export type SessionUsageContextBucketId = z.infer<typeof sessionUsageContextBucketIdSchema>;

const sessionUsageContextBucketSchema = z.object({
    bucket: sessionUsageContextBucketIdSchema,
    calls: count,
    inputTokens: count,
});
export type SessionUsageContextBucket = z.infer<typeof sessionUsageContextBucketSchema>;

const sessionUsageCacheBreakKindSchema = z.enum(['compaction', 'model', 'ttl', 'prefix']);
export type SessionUsageCacheBreakKind = z.infer<typeof sessionUsageCacheBreakKindSchema>;

const sessionUsageCachePointSchema = z.object({
    at: count,
    read: count,
    write: count,
    input: count,
    output: count,
    model: modelName.optional(),
    provider: usageAgentProviderSchema,
    breakKind: sessionUsageCacheBreakKindSchema.optional(),
    loopIndex: z.number().int().positive().optional(),
});
export type SessionUsageCachePoint = z.infer<typeof sessionUsageCachePointSchema>;

const sessionUsageCacheBreakSchema = z.object({
    index: count,
    at: count,
    kind: sessionUsageCacheBreakKindSchema,
    expected: count,
    kept: count,
    rewritten: count,
    rewriteUsd: usd.optional(),
    idleMs: count,
    ttlMinutes: z.number().positive().optional(),
    fromModel: modelName.optional(),
    toModel: modelName.optional(),
    fromResolvedModel: modelName.optional(),
    toResolvedModel: modelName.optional(),
    provider: usageAgentProviderSchema,
    loopIndex: z.number().int().positive().optional(),
});
export type SessionUsageCacheBreak = z.infer<typeof sessionUsageCacheBreakSchema>;

const sessionUsageCacheSchema = z.object({
    isPerRequestAvailable: z.boolean(),
    /**
     * Token-weighted share of total prompt input served from cache reads (`readTokens / promptTokens`), not a request
     * hit rate.
     */
    hitRate: z.number().min(0).max(1),
    readTokens: count,
    writeTokens: count,
    inputTokens: count,
    misses: count,
    compactions: count,
    missTokens: count,
    missUsd: usd,
    ttlMinutes: z.number().positive().optional(),
    cacheTtl: usageCacheTtlSchema.optional(),
    isHistoryTruncated: z.boolean(),
    peakContextTokens: count,
    gte180kCalls: count,
    gte200kCalls: count,
    contextBuckets: z.array(sessionUsageContextBucketSchema).max(5),
    points: z.array(sessionUsageCachePointSchema).max(300),
    breaks: z.array(sessionUsageCacheBreakSchema).max(50),
});

const sessionUsageToolRowSchema = z.object({
    name: toolName,
    count,
    failedCount: count,
    outputBytes: count,
    largeOutputCount: count,
    isDirectWait: z.boolean(),
});

const sessionUsageLargestOutputSchema = z.object({
    tool: toolName,
    outputBytes: count,
    provider: usageAgentProviderSchema,
});

const sessionUsageSkillRowSchema = z.object({
    name: skillSlug,
    count,
});

const sessionUsageToolsSchema = z.object({
    isAvailable: z.boolean(),
    isOutputBytesAvailable: z.boolean(),
    totalCalls: count,
    failedCalls: count,
    uniqueTools: count,
    totalOutputBytes: count,
    largeOutputCalls: count,
    directWaitCalls: count,
    largestOutput: sessionUsageLargestOutputSchema.optional(),
    tools: z.array(sessionUsageToolRowSchema).max(50),
    skills: z.array(sessionUsageSkillRowSchema).max(50),
});

const sessionUsageDelegatedChildSchema = z.object({
    sessionId: identifierSchema,
    title: z.string(),
    isArchived: z.boolean(),
    isDeleted: z.boolean(),
    isActive: z.boolean(),
    providers: z.array(usageAgentProviderSchema).max(agentProviderIds.length),
    sessions: count,
    costUsd: usd,
    tokens: count,
    activeMs: count,
    hasUnpriced: z.boolean(),
});
export type SessionUsageDelegatedChild = z.infer<typeof sessionUsageDelegatedChildSchema>;

const sessionUsageConversationSchema = z.object({
    provider: usageAgentProviderSchema,
    agentSessionId: z.string().min(1).max(200),
    isResumedFromOtherSession: z.boolean(),
    ownerSessionTitle: z.string().optional(),
    tokens: count,
    costUsd: usd,
    activeMs: count,
    firstActivityAt: count.optional(),
    lastActivityAt: count.optional(),
    isUnavailable: z.boolean(),
    hasUnpriced: z.boolean(),
});
export type SessionUsageConversation = z.infer<typeof sessionUsageConversationSchema>;

export const sessionUsageReportSchema = z.object({
    generatedAt: count,
    timeZone: z.string(),
    today: usageLocalDateSchema,
    session: z.object({
        id: identifierSchema,
        title: z.string(),
        projectId: identifierSchema.optional(),
        projectTitle: z.string(),
        isArchived: z.boolean(),
        isDeleted: z.boolean(),
        isProjectRemoved: z.boolean(),
        createdAt: count.optional(),
        providers: z.array(usageAgentProviderSchema).max(agentProviderIds.length),
    }),
    totals: z.object({
        tokens: usageTokenBreakdownSchema,
        cost: sessionUsageCostBreakdownSchema,
        activeMs: count,
        pullRequestsCreated: count,
        pullRequestsMerged: count,
        linesAdded: count,
        linesDeleted: count,
    }),
    models: z.array(sessionUsageModelRowSchema).max(100),
    execution: sessionUsageExecutionSchema,
    cache: sessionUsageCacheSchema,
    tools: sessionUsageToolsSchema,
    conversations: z.array(sessionUsageConversationSchema).max(50),
    delegated: z.object({
        totalSessions: count,
        activeSessions: count,
        costUsd: usd,
        tokens: count,
        activeMs: count,
        hasUnpriced: z.boolean(),
        children: z.array(sessionUsageDelegatedChildSchema).max(50),
    }),
    pullRequests: z.array(usagePullRequestRowSchema).max(50),
    limits: z.array(usageLimitSchema).max(agentProviderIds.length),
    weeklyLimitActivity: z.array(weeklyLimitActivitySchema).max(16).optional(),
    pricing: z.object({
        source: z.enum(['remote', 'cache', 'bundled']),
        updatedAt: count.optional(),
    }),
    coverage: z.object({
        agentSessions: count,
        unavailable: count,
        isScanPending: z.boolean(),
        pendingPullRequests: count,
        unpricedModels: z.array(modelName).max(50),
        providersWithoutTtft: z.array(usageAgentProviderSchema).max(agentProviderIds.length),
        providersWithoutTps: z.array(usageAgentProviderSchema).max(agentProviderIds.length),
        providersWithoutPerRequestCache: z
            .array(usageAgentProviderSchema)
            .max(agentProviderIds.length),
    }),
});
export type SessionUsageReport = z.infer<typeof sessionUsageReportSchema>;
