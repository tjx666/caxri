import type {
    AgentProvider,
    ProjectRecord,
    SessionRecord,
    SessionUsageConversation,
    SessionUsageDelegatedChild,
    SessionUsageReport,
    UsageLimit,
    UsagePullRequestRow,
    WeeklyLimitActivity,
} from '@caxri/protocol';
import { agentProviderIds } from '@caxri/protocol';

import type { AgentSessionUsageRow, PullRequestOutcomeRow } from '../../db';
import { LocalClock } from '../local-clock';
import type { PricingSource } from '../pricing';
import { costComponentsOf } from '../pricing';
import { parsePullRequestUrl } from '../pull-requests';
import type { UsageRecord } from '../record';
import { NATIVE_COST_TICKS_PER_USD } from '../record';
import type { ModelPriceLookup } from '../summary';
import { addToBreakdown, emptyTokenBreakdown, pricedUsageBuckets } from '../summary';
import type { ModelAccumulator } from './fold-session-analyses';
import {
    buildModelRows,
    ensureModelAccumulator,
    foldConversationAnalyses,
} from './fold-session-analyses';
import type { ConversationAnalysis } from './types';

const MAX_CONVERSATIONS = 50;
const MAX_DELEGATED_CHILDREN = 50;
const MAX_PULL_REQUESTS = 50;
const MAX_UNPRICED_MODELS = 50;
const DELETED_SESSION_TITLE = 'Deleted Session';
const REMOVED_PROJECT_TITLE = 'Removed Project';

interface SessionUsageLedgerEntry {
    row: AgentSessionUsageRow;
    record?: UsageRecord;
}

export interface SessionUsageDelegatedChildInput {
    sessionId: string;
    costUsd: number;
    tokens: number;
    activeMs: number;
    sessionCount: number;
    isPartial: boolean;
    isActive: boolean;
    providers: AgentProvider[];
}

export interface BuildSessionUsageReportInput {
    sessionId: string;
    timeZone: string;
    now: number;
    session?: SessionRecord;
    sessions: readonly SessionRecord[];
    projects: readonly ProjectRecord[];
    entries: readonly SessionUsageLedgerEntry[];
    analyses: ReadonlyMap<string, ConversationAnalysis>;
    delegatedChildren: readonly SessionUsageDelegatedChildInput[];
    delegatedIsTruncated?: boolean;
    pullRequests: readonly PullRequestOutcomeRow[];
    limits: readonly UsageLimit[];
    weeklyLimitActivity?: readonly WeeklyLimitActivity[];
    priceOf: ModelPriceLookup;
    pricing: { source: PricingSource; updatedAt?: number };
    isScanPending: boolean;
    pendingPullRequests?: number;
}

/**
 * Pure builder for the dedicated single-Session Usage analysis report. Aggregates ledger cost/token breakdowns,
 * delegates per-conversation transcript folding to {@link foldConversationAnalyses}, and attaches delegated children,
 * all-state pull requests, and live account plan limits.
 */
export function buildSessionUsageReport(input: BuildSessionUsageReportInput): SessionUsageReport {
    const clock = new LocalClock(input.timeZone);
    const today = clock.at(input.now).date;
    const sessionsById = new Map(input.sessions.map((session) => [session.id, session]));
    const projectsById = new Map(input.projects.map((project) => [project.id, project]));

    const firstRowProjectId = input.entries[0]?.row.projectId;
    const rawProjectId = input.session?.projectId ?? firstRowProjectId;
    const rawProject = rawProjectId ? projectsById.get(rawProjectId) : undefined;
    const ownerProject = rawProject?.ownerProjectId
        ? projectsById.get(rawProject.ownerProjectId)
        : rawProject;

    const totalsTokens = emptyTokenBreakdown();
    const costParts = {
        uncachedInputUsd: 0,
        cacheReadUsd: 0,
        cacheWriteUsd: 0,
        outputUsd: 0,
        totalUsd: 0,
        cacheSavingsUsd: 0,
        longContextTokens: 0,
        priorityTokens: 0,
    };
    let activeMs = 0;
    let firstActivityAt: number | undefined;
    let lastActivityAt: number | undefined;

    const providersSeen = new Set<AgentProvider>();
    const unpriced = new Set<string>();
    const modelMap = new Map<string, ModelAccumulator>();
    const conversations: SessionUsageConversation[] = [];
    const pullRequestUrls = new Set<string>();

    const sortedEntries = input.entries.toSorted(
        (a, b) => (a.record?.firstAt ?? 0) - (b.record?.firstAt ?? 0),
    );

    for (const { row, record } of sortedEntries) {
        providersSeen.add(row.provider);
        let convTokens = 0;
        let convCostUsd = 0;
        let convActiveMs = 0;
        let isConvHasUnpriced = false;
        if (record) {
            if (record.firstAt !== undefined)
                firstActivityAt =
                    firstActivityAt === undefined
                        ? record.firstAt
                        : Math.min(firstActivityAt, record.firstAt);
            if (record.lastAt !== undefined)
                lastActivityAt =
                    lastActivityAt === undefined
                        ? record.lastAt
                        : Math.max(lastActivityAt, record.lastAt);
            for (const url of record.pullRequests) pullRequestUrls.add(url);
            for (const [, ms] of record.activity) {
                activeMs += ms;
                convActiveMs += ms;
            }
            for (const bucket of pricedUsageBuckets(record, input.priceOf)) {
                addToBreakdown(totalsTokens, bucket.tokens);
                convTokens += bucket.total;
                convCostUsd += bucket.costUsd;
                costParts.totalUsd += bucket.costUsd;
                costParts.cacheSavingsUsd += bucket.cacheSavingsUsd;
                if (!bucket.isPriced) {
                    unpriced.add(bucket.model);
                    isConvHasUnpriced = true;
                }
                const modelRow = ensureModelAccumulator(modelMap, row.provider, bucket.model);
                addToBreakdown(modelRow.tokens, bucket.tokens);
                modelRow.costUsd += bucket.costUsd;
                modelRow.cacheSavingsUsd += bucket.cacheSavingsUsd;
                modelRow.isPriced ||= bucket.isPriced;
            }
            for (const [, modelIndex, ...values] of record.tokens) {
                const modelName = record.models[modelIndex] ?? 'unknown';
                const floorK = values[6];
                const nativeTicks = values[7] ?? undefined;
                const serviceTier = values[8];
                const tokens = {
                    input: values[0],
                    output: values[1],
                    cacheRead: values[2],
                    cacheWrite: values[3],
                    cacheWrite1h: values[4],
                    reasoning: values[5],
                };
                const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
                const modelRow = ensureModelAccumulator(modelMap, row.provider, modelName);
                if (floorK > 0) {
                    costParts.longContextTokens += total;
                    modelRow.longContextTokens += total;
                }
                if (serviceTier === 'priority') {
                    costParts.priorityTokens += total;
                    modelRow.priorityTokens += total;
                }
                const price = input.priceOf(modelName);
                if (price && nativeTicks === undefined) {
                    const split = costComponentsOf(tokens, price, {
                        contextFloorK: floorK,
                        serviceTier,
                    });
                    costParts.uncachedInputUsd += split.uncachedInputUsd;
                    costParts.cacheReadUsd += split.cacheReadUsd;
                    costParts.cacheWriteUsd += split.cacheWriteUsd;
                    costParts.outputUsd += split.outputUsd;
                } else if (nativeTicks !== undefined) {
                    const nativeUsd = nativeTicks / NATIVE_COST_TICKS_PER_USD;
                    const weightSum =
                        tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output;
                    if (weightSum > 0) {
                        costParts.uncachedInputUsd += nativeUsd * (tokens.input / weightSum);
                        costParts.cacheReadUsd += nativeUsd * (tokens.cacheRead / weightSum);
                        costParts.cacheWriteUsd += nativeUsd * (tokens.cacheWrite / weightSum);
                        costParts.outputUsd += nativeUsd * (tokens.output / weightSum);
                    }
                }
            }
        }
        const isResumed = row.sessionId !== input.sessionId;
        const ownerSession = isResumed ? sessionsById.get(row.sessionId) : undefined;
        conversations.push({
            provider: row.provider,
            agentSessionId: row.agentSessionId,
            isResumedFromOtherSession: isResumed,
            ...(isResumed && { ownerSessionTitle: ownerSession?.title ?? DELETED_SESSION_TITLE }),
            tokens: convTokens,
            costUsd: convCostUsd,
            activeMs: Math.round(convActiveMs),
            ...(record?.firstAt !== undefined && { firstActivityAt: record.firstAt }),
            ...(record?.lastAt !== undefined && { lastActivityAt: record.lastAt }),
            isUnavailable: !record,
            hasUnpriced: isConvHasUnpriced,
        });
    }

    const folded = foldConversationAnalyses({
        entries: sortedEntries,
        analyses: input.analyses,
        modelMap,
        priceOf: input.priceOf,
        initialFirstActivityAt: firstActivityAt,
        initialLastActivityAt: lastActivityAt,
    });

    const effectiveRead = folded.isPerRequestCacheAvailable
        ? folded.cacheReadTokens
        : totalsTokens.cacheRead;
    const effectiveWrite = folded.isPerRequestCacheAvailable
        ? folded.cacheWriteTokens
        : totalsTokens.cacheWrite;
    const effectiveInput = folded.isPerRequestCacheAvailable
        ? folded.cacheInputTokens
        : totalsTokens.input;
    const totalPrompt = effectiveInput + effectiveRead + effectiveWrite;
    const hitRate = totalPrompt > 0 ? effectiveRead / totalPrompt : 0;

    const outcomesByUrl = new Map(input.pullRequests.map((outcome) => [outcome.url, outcome]));
    let pullRequestsCreated = 0;
    let pullRequestsMerged = 0;
    let linesAdded = 0;
    let linesDeleted = 0;
    let pendingPullRequests = input.pendingPullRequests ?? 0;
    const pullRequestRows: UsagePullRequestRow[] = [];
    for (const url of pullRequestUrls) {
        const outcome = outcomesByUrl.get(url);
        if (!outcome) {
            pendingPullRequests += 1;
            continue;
        }
        if (outcome.state === 'missing') continue;
        if (outcome.openedAt !== null) pullRequestsCreated += 1;
        if (outcome.state === 'merged') {
            pullRequestsMerged += 1;
            linesAdded += outcome.additions;
            linesDeleted += outcome.deletions;
        }
        const identity = parsePullRequestUrl(url);
        if (!identity) continue;
        pullRequestRows.push({
            url,
            number: identity.number,
            repository: `${identity.owner}/${identity.repo}`,
            title: outcome.title,
            state: outcome.state,
            ...(outcome.mergedAt !== null && { mergedAt: outcome.mergedAt }),
            sessionId: input.sessionId,
            additions: outcome.additions,
            deletions: outcome.deletions,
        });
    }

    const delegatedChildren: SessionUsageDelegatedChild[] = input.delegatedChildren
        .map((child) => {
            const record = sessionsById.get(child.sessionId);
            return {
                sessionId: child.sessionId,
                title: record?.title ?? DELETED_SESSION_TITLE,
                isArchived: record?.archivedAt !== undefined,
                isDeleted: record === undefined,
                isActive: child.isActive,
                providers: child.providers,
                sessions: child.sessionCount,
                costUsd: child.costUsd,
                tokens: child.tokens,
                activeMs: Math.round(child.activeMs),
                hasUnpriced: child.isPartial,
            };
        })
        .toSorted((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens)
        .slice(0, MAX_DELEGATED_CHILDREN);
    const delegatedCostUsd = input.delegatedChildren.reduce((sum, item) => sum + item.costUsd, 0);
    const delegatedTokens = input.delegatedChildren.reduce((sum, item) => sum + item.tokens, 0);
    const delegatedActiveMs = input.delegatedChildren.reduce((sum, item) => sum + item.activeMs, 0);
    const delegatedTotalSessions = input.delegatedChildren.reduce(
        (sum, item) => sum + item.sessionCount,
        0,
    );
    const delegatedActiveSessions = input.delegatedChildren.filter((item) => item.isActive).length;
    const delegatedHasUnpriced =
        Boolean(input.delegatedIsTruncated) ||
        input.delegatedChildren.some((item) => item.isPartial);

    const wallMs =
        folded.firstActivityAt !== undefined && folded.lastActivityAt !== undefined
            ? Math.max(0, folded.lastActivityAt - folded.firstActivityAt)
            : 0;
    const sessionProviders = agentProviderIds.filter((provider) => providersSeen.has(provider));
    const filteredLimits =
        sessionProviders.length > 0
            ? input.limits.filter((limit) => providersSeen.has(limit.provider))
            : [...input.limits];

    return {
        generatedAt: input.now,
        timeZone: input.timeZone,
        today,
        session: {
            id: input.sessionId,
            title: input.session?.title ?? DELETED_SESSION_TITLE,
            ...(ownerProject && { projectId: ownerProject.id }),
            projectTitle: ownerProject?.title ?? REMOVED_PROJECT_TITLE,
            isArchived: input.session?.archivedAt !== undefined,
            isDeleted: input.session === undefined,
            isProjectRemoved: ownerProject === undefined,
            ...(input.session?.createdAt !== undefined && { createdAt: input.session.createdAt }),
            providers: sessionProviders,
        },
        totals: {
            tokens: totalsTokens,
            cost: {
                ...costParts,
                ...(folded.isPerRequestCacheAvailable && {
                    cacheMissRewriteUsd: folded.cacheMissUsd,
                }),
                ownCostUsd: costParts.totalUsd,
                delegatedCostUsd,
                combinedCostUsd: costParts.totalUsd + delegatedCostUsd,
            },
            activeMs: Math.round(activeMs),
            pullRequestsCreated,
            pullRequestsMerged,
            linesAdded,
            linesDeleted,
        },
        models: buildModelRows(modelMap, input.priceOf),
        execution: {
            ...(folded.firstActivityAt !== undefined && {
                firstActivityAt: folded.firstActivityAt,
            }),
            ...(folded.lastActivityAt !== undefined && { lastActivityAt: folded.lastActivityAt }),
            wallMs: Math.round(wallMs),
            activeMs: Math.round(activeMs),
            ...(folded.generationMs !== undefined && { generationMs: folded.generationMs }),
            totalLoops: folded.totalLoops,
            totalSteps: folded.totalSteps,
            avgStepsPerLoop: folded.avgStepsPerLoop,
            avgLoopMs: folded.avgLoopMs,
            ...(folded.longestLoop && { longestLoop: folded.longestLoop }),
            ...(folded.costliestLoop && { costliestLoop: folded.costliestLoop }),
            loops: folded.loops,
            isLoopsTruncated: folded.isLoopsTruncated,
        },
        cache: {
            isPerRequestAvailable: folded.isPerRequestCacheAvailable,
            hitRate,
            readTokens: effectiveRead,
            writeTokens: effectiveWrite,
            inputTokens: effectiveInput,
            misses: folded.cacheMisses,
            compactions: folded.cacheCompactions,
            missTokens: folded.cacheMissTokens,
            missUsd: folded.cacheMissUsd,
            ...(folded.cacheTtlMinutes !== undefined && { ttlMinutes: folded.cacheTtlMinutes }),
            ...(folded.cacheTtl && { cacheTtl: folded.cacheTtl }),
            isHistoryTruncated: folded.isCacheHistoryTruncated,
            peakContextTokens: folded.peakContextTokens,
            gte180kCalls: folded.gte180kCalls,
            gte200kCalls: folded.gte200kCalls,
            contextBuckets: folded.contextBuckets,
            points: folded.points,
            breaks: folded.breaks,
        },
        tools: folded.tools,
        conversations: conversations.slice(0, MAX_CONVERSATIONS),
        delegated: {
            totalSessions: delegatedTotalSessions,
            activeSessions: delegatedActiveSessions,
            costUsd: delegatedCostUsd,
            tokens: delegatedTokens,
            activeMs: Math.round(delegatedActiveMs),
            hasUnpriced: delegatedHasUnpriced,
            children: delegatedChildren,
        },
        pullRequests: pullRequestRows
            .toSorted((a, b) => (b.mergedAt ?? 0) - (a.mergedAt ?? 0))
            .slice(0, MAX_PULL_REQUESTS),
        limits: filteredLimits,
        ...(input.weeklyLimitActivity && { weeklyLimitActivity: [...input.weeklyLimitActivity] }),
        pricing: input.pricing,
        coverage: {
            agentSessions: sortedEntries.length,
            unavailable: sortedEntries.filter(({ record }) => !record).length,
            isScanPending: input.isScanPending,
            pendingPullRequests,
            unpricedModels: [...unpriced]
                .toSorted((a, b) => a.localeCompare(b))
                .slice(0, MAX_UNPRICED_MODELS),
            providersWithoutTtft: folded.providersWithoutTtft,
            providersWithoutTps: folded.providersWithoutTps,
            providersWithoutPerRequestCache: folded.providersWithoutPerRequestCache,
        },
    };
}
