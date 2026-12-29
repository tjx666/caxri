import type {
    AgentProvider,
    SessionUsageReport,
    SessionUsageReportParameters,
    UsageLimit,
} from '@caxri/protocol';
import { agentProviderIds, isDelegationActive } from '@caxri/protocol';

import { delegatedDescendants } from '../../agent-delegation';
import type { AgentEnvironment } from '../../agents';
import { hasForeverCodexCache, readCodexAuthMode } from '../../agents';
import type { CaxriDatabase } from '../../db';
import type { SessionRowSync } from '../ledger-sync/session-row-sync';
import type { LiveAgentUsage } from '../live-usage';
import { LocalClock } from '../local-clock';
import type { PlanLimitRefresh } from '../plan-limit-refresh';
import type { ModelPricing } from '../pricing';
import type { PullRequestPass } from '../pull-request-pass/pull-request-pass';
import { parseUsageRecord } from '../record';
import type { UsageLedgerEntry } from '../report';
import type { ClaudeTranscriptMisses } from '../scanner';
import { UsageTranscriptLocator } from '../scanner';
import { summarizeUsage } from '../summary';
import type { UsageNoticeDismissals } from '../usage-notice-dismissals';
import { analyzeConversation } from './analyze-conversation';
import type { SessionUsageDelegatedChildInput } from './build-session-report';
import { buildSessionUsageReport } from './build-session-report';
import type { ConversationAnalysis } from './types';

export interface CollectSessionUsageReportDependencies {
    database: CaxriDatabase;
    environment: AgentEnvironment;
    claudeMisses: ClaudeTranscriptMisses;
    sessionRows: SessionRowSync;
    pricing: ModelPricing;
    live: LiveAgentUsage;
    planLimits: PlanLimitRefresh;
    noticeDismissals: UsageNoticeDismissals;
    pullRequestPass: PullRequestPass;
    loadPricing: () => Promise<void>;
    now: () => number;
}

function summarizeDescendantEntries(
    descendantEntries: readonly UsageLedgerEntry[],
    priceOf: (model: string) => ReturnType<ModelPricing['priceOf']>,
) {
    let costUsd = 0;
    let tokens = 0;
    let activeMs = 0;
    let isPartial = false;
    let hasUsage = false;
    const providers = new Set<AgentProvider>();
    for (const { row, record } of descendantEntries) {
        if (!record) continue;
        const summary = summarizeUsage(record, priceOf);
        if (summary.tokens.total > 0 || summary.activeMs > 0) {
            hasUsage = true;
            providers.add(row.provider);
        }
        costUsd += summary.costUsd;
        tokens += summary.tokens.total;
        activeMs += summary.activeMs;
        if (summary.unpricedModels.length > 0) isPartial = true;
    }
    return { costUsd, tokens, activeMs, isPartial, hasUsage, providers };
}

/**
 * Orchestrates a single-Session Usage analysis report: refreshes only that Session's transcript tree (plus resumed
 * conversations bound to its Terminals), requests live plan limits from active Terminals, runs cached per-provider
 * transcript analyzers, gathers delegated descendants, merges live and ledger quota readings, and delegates pure
 * aggregation to {@link buildSessionUsageReport}.
 */
export async function collectSessionUsageReport(
    dependencies: CollectSessionUsageReportDependencies,
    parameters: SessionUsageReportParameters,
): Promise<SessionUsageReport> {
    const { database, environment } = dependencies;
    const { sessionId, timeZone, forceRefresh } = parameters;
    const terminals = database.listTerminals(sessionId);
    const boundKeys = new Set<string>();
    for (const terminal of terminals) {
        if (terminal.provider) dependencies.planLimits.request(terminal.provider, terminal.id);
        if (terminal.provider && terminal.agentSessionId)
            boundKeys.add(`${terminal.provider}:${terminal.agentSessionId}`);
    }
    const [, isScanPending] = await Promise.all([
        dependencies.loadPricing(),
        dependencies.sessionRows.syncTree(sessionId, {
            force: forceRefresh,
            extraBoundKeys: boundKeys,
        }),
    ]);

    const priceOf = (model: string) => dependencies.pricing.priceOf(model);
    const allLedgerEntries: UsageLedgerEntry[] = database.agentSessionUsage
        .list()
        .map((row) => ({ row, record: parseUsageRecord(row.usageJson) }));

    const entryMap = new Map<string, UsageLedgerEntry>();
    for (const entry of allLedgerEntries) {
        const key = `${entry.row.provider}:${entry.row.agentSessionId}`;
        if (entry.row.sessionId === sessionId || boundKeys.has(key)) entryMap.set(key, entry);
    }
    const entries = entryMap.values().toArray();
    dependencies.pullRequestPass.schedule(entries);

    const hasCodexEntry = entries.some(({ row }) => row.provider === 'codex');
    const codexCacheForever = hasCodexEntry
        ? hasForeverCodexCache(await readCodexAuthMode(environment))
        : false;
    const locator = new UsageTranscriptLocator(environment, dependencies.claudeMisses, () =>
        dependencies.now(),
    );
    const analyses = new Map<string, ConversationAnalysis>();
    await Promise.all(
        entries.map(async ({ row }) => {
            const key = `${row.provider}:${row.agentSessionId}`;
            try {
                const files = await locator.locate(row);
                if (!files) return;
                analyses.set(
                    key,
                    await analyzeConversation(
                        row.provider,
                        row.agentSessionId,
                        files,
                        priceOf,
                        row.provider === 'codex' ? { codexCacheForever } : undefined,
                    ),
                );
            } catch {
                // Missing or unreadable transcripts degrade to ledger aggregates without failing the report.
            }
        }),
    );

    const { branchOf, isTruncated, truncatedBranches } = delegatedDescendants(database, sessionId);
    const childSessionIds = branchOf.keys().toArray();
    const childRowsBySession = new Map<string, UsageLedgerEntry[]>();
    for (const row of database.agentSessionUsage.listForSessions(childSessionIds)) {
        const list = childRowsBySession.get(row.sessionId) ?? [];
        list.push({ row, record: parseUsageRecord(row.usageJson) });
        childRowsBySession.set(row.sessionId, list);
    }
    const activeChildSessions = new Set(
        database.agentDelegations
            .receiptsForSessions(childSessionIds)
            .filter((receipt) => isDelegationActive(receipt))
            .map((receipt) => receipt.sessionId),
    );
    const childMap = new Map<
        string,
        Omit<SessionUsageDelegatedChildInput, 'providers'> & { providers: Set<AgentProvider> }
    >();
    for (const [descendantId, branchId] of branchOf) {
        const descendantEntries = childRowsBySession.get(descendantId) ?? [];
        const isActive = activeChildSessions.has(descendantId);
        const { costUsd, tokens, activeMs, isPartial, hasUsage, providers } =
            summarizeDescendantEntries(descendantEntries, priceOf);
        if (!hasUsage && !isActive) continue;
        const child = childMap.get(branchId) ?? {
            sessionId: branchId,
            costUsd: 0,
            tokens: 0,
            activeMs: 0,
            sessionCount: 0,
            isPartial: false,
            isActive: false,
            providers: new Set<AgentProvider>(),
        };
        child.sessionCount += 1;
        if (hasUsage) {
            child.costUsd += costUsd;
            child.tokens += tokens;
            child.activeMs += activeMs;
            child.isPartial ||= isPartial;
            for (const provider of providers) child.providers.add(provider);
        }
        child.isActive ||= isActive;
        childMap.set(branchId, child);
    }
    for (const branchId of truncatedBranches) {
        const child = childMap.get(branchId);
        if (child) child.isPartial = true;
    }
    const delegatedChildren: SessionUsageDelegatedChildInput[] = childMap
        .values()
        .map((child) => ({
            ...child,
            providers: agentProviderIds.filter((provider) => child.providers.has(provider)),
        }))
        .toArray();

    const ledgerLimits: UsageLimit[] = [];
    for (const { row, record } of allLedgerEntries) {
        if (record?.rateLimits) ledgerLimits.push({ provider: row.provider, ...record.rateLimits });
    }
    dependencies.live.observeLimits(ledgerLimits);
    const limits = dependencies.live
        .limits()
        .map((limit) => dependencies.noticeDismissals.attach(limit));

    const now = dependencies.now();
    const today = new LocalClock(timeZone).at(now).date;
    const sessions = database.listSessions();
    const session = sessions.find((item) => item.id === sessionId);
    const weeklyLimitActivity = dependencies.live.weeklyLimitsByDay(
        { timeZone, today },
        allLedgerEntries,
    );

    return buildSessionUsageReport({
        sessionId,
        timeZone,
        now,
        session,
        sessions,
        projects: database.listProjects(),
        entries,
        analyses,
        delegatedChildren,
        delegatedIsTruncated: isTruncated,
        pullRequests: database.agentSessionUsage.listPullRequestOutcomes(),
        limits,
        weeklyLimitActivity,
        priceOf,
        pricing: { source: dependencies.pricing.source, updatedAt: dependencies.pricing.updatedAt },
        isScanPending,
    });
}
