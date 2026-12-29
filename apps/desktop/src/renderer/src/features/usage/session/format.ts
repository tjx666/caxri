import type {
    SessionUsageCacheBreakKind,
    SessionUsageContextBucketId,
    SessionUsageCostBreakdown,
    SessionUsageModelRow,
    SessionUsageReport,
} from '@caxri/protocol';
import { agentProviderCatalog, formatPercent, formatTokens, formatUsd } from '@caxri/protocol';
import { formatBytes } from '@caxri/utils';

import type { Translate, TranslationKey } from '../../../i18n';
import { formatCount } from '../../../lib/locale-format';
import { localizedDuration } from '../../../lib/usage-format';
import { formatTimestampDate } from '../usage-metrics';
import { displayModelName } from '../usage-presentation';

export interface SessionCostSegment {
    key: 'uncachedInput' | 'cacheRead' | 'cacheWrite' | 'output' | 'delegated';
    usd: number;
    share: number;
    labelKey: TranslationKey;
    barClass: string;
    swatchClass: string;
}

const CONTEXT_BUCKET_LABELS: Record<SessionUsageContextBucketId, string> = {
    'lt_32k': '<32K',
    '32k_64k': '32–64K',
    '64k_128k': '64–128K',
    '128k_192k': '128–192K',
    'gte_192k': '≥192K',
};

const CACHE_BREAK_CAUSE_KEYS: Record<SessionUsageCacheBreakKind, TranslationKey> = {
    compaction: 'usage.session.cacheBreak.compaction',
    model: 'usage.session.cacheBreak.model',
    ttl: 'usage.session.cacheBreak.ttl',
    prefix: 'usage.session.cacheBreak.prefix',
};

export function sessionContextBucketLabel(bucket: SessionUsageContextBucketId): string {
    return CONTEXT_BUCKET_LABELS[bucket];
}

export function sessionCacheBreakCauseKey(kind: SessionUsageCacheBreakKind): TranslationKey {
    return CACHE_BREAK_CAUSE_KEYS[kind];
}

/**
 * Formats output speed as `85 tok/s`, or a dash placeholder when unmeasured.
 */
export function formatTps(tps: number | undefined): string {
    if (tps === undefined || !Number.isFinite(tps) || tps <= 0) return '—';
    return tps >= 100 ? `${Math.round(tps)} tok/s` : `${tps.toFixed(1)} tok/s`;
}

/**
 * Formats time-to-first-token as `420ms` or `1.4s`, or a dash placeholder when unmeasured or non-positive.
 */
export function formatTtft(ms: number | undefined): string {
    if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return '—';
    if (ms < 1_000) return `${Math.round(ms)}ms`;
    return `${(ms / 1_000).toFixed(ms >= 10_000 ? 0 : 1)}s`;
}

export function formatStepCount(count: number, t: Translate): string {
    return t(count === 1 ? 'usage.session.count.stepOne' : 'usage.session.count.stepOther', {
        count: formatCount(count, t.locale),
    });
}

function formatToolCallCount(count: number, t: Translate): string {
    return t(
        count === 1 ? 'usage.session.count.toolCallOne' : 'usage.session.count.toolCallOther',
        { count: formatCount(count, t.locale) },
    );
}

export function formatToolCount(count: number, t: Translate): string {
    return t(count === 1 ? 'usage.session.count.toolOne' : 'usage.session.count.toolOther', {
        count: formatCount(count, t.locale),
    });
}

/**
 * Whether either the polled query or a manual `forceRefresh` failed while an earlier report is still shown. Clears a
 * prior manual-refresh error once a newer poll response arrives.
 */
export function didSessionUsageRefreshFail(
    query: { data: unknown; isError: boolean; dataUpdatedAt?: number },
    manualRefresh: { isError: boolean; submittedAt?: number },
): boolean {
    if (query.data === undefined) return false;
    if (query.isError) return true;
    if (!manualRefresh.isError) return false;
    if (
        query.dataUpdatedAt !== undefined &&
        manualRefresh.submittedAt !== undefined &&
        query.dataUpdatedAt > manualRefresh.submittedAt
    )
        return false;
    return true;
}

/**
 * Resolves whether the single-Session Usage body should render a scan skeleton, the empty state, or full report cards.
 */
export function sessionUsageBodyState(report: SessionUsageReport): 'scanning' | 'empty' | 'ready' {
    if (
        report.totals.tokens.total === 0 &&
        report.coverage.isScanPending &&
        report.pullRequests.length === 0 &&
        report.delegated.children.length === 0
    )
        return 'scanning';
    if (
        report.totals.tokens.total === 0 &&
        !report.coverage.isScanPending &&
        report.pullRequests.length === 0 &&
        report.delegated.children.length === 0 &&
        !report.tools.isAvailable
    )
        return 'empty';
    return 'ready';
}

/**
 * Drops zero-token ghost model rows so the Models & speed table only lists models that actually processed tokens.
 */
export function visibleSessionModels(
    models: readonly SessionUsageModelRow[],
): SessionUsageModelRow[] {
    return models.filter((row) => row.tokens.total > 0);
}

/**
 * Whether a model row carries a valid positive TTFT measurement to render instead of a dash placeholder.
 */
export function hasValidTtft(
    row: Pick<SessionUsageModelRow, 'avgTtftMs' | 'p50TtftMs' | 'ttftSamples'>,
): boolean {
    if (row.ttftSamples <= 0) return false;
    const displayed = row.p50TtftMs ?? row.avgTtftMs;
    return displayed !== undefined && Number.isFinite(displayed) && displayed > 0;
}

/**
 * Formats loop duration with second-level resolution for rounds under an hour (`9s`, `1m 5s`), falling back to
 * {@link localizedDuration} for longer runs.
 */
export function formatLoopDuration(ms: number, t: Translate): string {
    if (ms <= 0) return t('usage.session.duration.seconds', { seconds: 0 });
    if (ms < 1_000) return t('usage.session.duration.lessThanSecond');
    const totalSeconds = Math.round(ms / 1_000);
    if (totalSeconds < 60) return t('usage.session.duration.seconds', { seconds: totalSeconds });
    if (totalSeconds < 3_600) {
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        return seconds > 0
            ? t('usage.session.duration.minutesSeconds', { minutes, seconds })
            : localizedDuration(minutes * 60_000, t);
    }
    return localizedDuration(ms, t);
}

/**
 * Formats a clock instant (`14:32:08`) in the report's IANA time zone.
 */
export function formatClockTime(at: number, timeZone: string, locale: string): string {
    try {
        return new Intl.DateTimeFormat(locale, {
            timeZone,
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
        }).format(at);
    } catch {
        return new Date(at).toISOString().slice(11, 19);
    }
}

/**
 * Splits total combined cost into stacked bar segments for "Where the money went".
 */
export function sessionCostSegments(cost: SessionUsageCostBreakdown): SessionCostSegment[] {
    const total = cost.combinedCostUsd;
    const raw: Array<Omit<SessionCostSegment, 'share'>> = [
        {
            key: 'uncachedInput',
            usd: cost.uncachedInputUsd,
            labelKey: 'usage.session.cost.uncachedInput',
            barClass: 'bg-muted',
            swatchClass: 'bg-muted',
        },
        {
            key: 'cacheRead',
            usd: cost.cacheReadUsd,
            labelKey: 'usage.session.cost.cacheRead',
            barClass: 'bg-success',
            swatchClass: 'bg-success',
        },
        {
            key: 'cacheWrite',
            usd: cost.cacheWriteUsd,
            labelKey: 'usage.session.cost.cacheWrite',
            barClass: 'bg-warning',
            swatchClass: 'bg-warning',
        },
        {
            key: 'output',
            usd: cost.outputUsd,
            labelKey: 'usage.session.cost.output',
            barClass: 'bg-chart',
            swatchClass: 'bg-chart',
        },
        {
            key: 'delegated',
            usd: cost.delegatedCostUsd,
            labelKey: 'usage.session.cost.delegated',
            barClass: 'bg-merged',
            swatchClass: 'bg-merged',
        },
    ];
    return raw
        .filter((item) => item.usd > 0)
        .map((item) => ({ ...item, share: total > 0 ? item.usd / total : 0 }));
}

/**
 * Practical and memorable highlights derived from one Session report.
 */
export function sessionHighlightFacts(t: Translate, report: SessionUsageReport): string[] {
    const facts: string[] = [];
    const { totals, models, execution, cache, tools, delegated } = report;

    if (totals.cost.cacheSavingsUsd > 0) {
        const baseline = totals.cost.ownCostUsd + totals.cost.cacheSavingsUsd;
        const share = baseline > 0 ? totals.cost.cacheSavingsUsd / baseline : 0;
        facts.push(
            t('usage.session.highlight.cacheSavings', {
                savings: formatUsd(totals.cost.cacheSavingsUsd),
                percent: formatPercent(share),
            }),
        );
    }
    const topModel = models.at(0);
    if (topModel && totals.cost.ownCostUsd > 0 && topModel.costUsd > 0) {
        facts.push(
            t('usage.session.highlight.topModel', {
                model: displayModelName(topModel.model, topModel.resolvedModel),
                percent: formatPercent(topModel.costUsd / totals.cost.ownCostUsd),
            }),
        );
    }
    if (execution.longestLoop && execution.longestLoop.durationMs > 0) {
        facts.push(
            t('usage.session.highlight.longestLoop', {
                index: execution.longestLoop.index,
                duration: formatLoopDuration(execution.longestLoop.durationMs, t),
                steps: formatStepCount(execution.longestLoop.steps, t),
                calls: formatToolCallCount(execution.longestLoop.toolCalls, t),
            }),
        );
    }
    const topTool = tools.tools.at(0);
    if (topTool) {
        facts.push(
            t(
                topTool.count === 1
                    ? 'usage.session.highlight.topToolOne'
                    : 'usage.session.highlight.topToolOther',
                {
                    tool: topTool.name,
                    count: formatCount(topTool.count, t.locale),
                },
            ),
        );
    }
    if (tools.largestOutput && tools.largestOutput.outputBytes > 0) {
        facts.push(
            t('usage.session.highlight.largestOutput', {
                tool: tools.largestOutput.tool,
                size: formatBytes(tools.largestOutput.outputBytes),
            }),
        );
    }
    if (cache.misses > 0) {
        facts.push(
            t(
                cache.misses === 1
                    ? 'usage.session.highlight.cacheMissesOne'
                    : 'usage.session.highlight.cacheMissesOther',
                {
                    misses: formatCount(cache.misses, t.locale),
                    tokens: formatTokens(cache.missTokens),
                },
            ),
        );
    }
    if (tools.directWaitCalls > 0) {
        facts.push(
            t('usage.session.highlight.directWaits', {
                count: formatCount(tools.directWaitCalls, t.locale),
            }),
        );
    }
    if (delegated.totalSessions > 0 && totals.cost.combinedCostUsd > 0) {
        facts.push(
            t(
                delegated.totalSessions === 1
                    ? 'usage.session.highlight.delegatedShareOne'
                    : 'usage.session.highlight.delegatedShareOther',
                {
                    sessions: formatCount(delegated.totalSessions, t.locale),
                    cost: formatUsd(delegated.costUsd),
                    percent: formatPercent(delegated.costUsd / totals.cost.combinedCostUsd),
                },
            ),
        );
    }
    return facts;
}

/**
 * Honest coverage and capability notes explaining estimates, missing prices, or provider metric gaps.
 */
export function sessionCoverageNotes(t: Translate, report: SessionUsageReport): string[] {
    const notes: string[] = [];
    const source =
        report.pricing.source === 'bundled'
            ? t('usage.coverage.bundledPrices')
            : t('usage.coverage.liteLlmPrices', {
                  date: report.pricing.updatedAt
                      ? formatTimestampDate(t, report.pricing.updatedAt)
                      : t('usage.coverage.recently'),
              });
    notes.push(t('usage.coverage.priceBasis', { source }));

    const listNames = (
        providers: ReadonlyArray<SessionUsageReport['session']['providers'][number]>,
    ) => providers.map((provider) => agentProviderCatalog[provider].displayName).join(', ');

    if (report.coverage.unpricedModels.length > 0) {
        notes.push(
            t('usage.coverage.unpricedModels', {
                models: report.coverage.unpricedModels.join(', '),
            }),
        );
    }
    if (report.coverage.providersWithoutTtft.length > 0) {
        notes.push(
            t('usage.session.coverage.noTtft', {
                providers: listNames(report.coverage.providersWithoutTtft),
            }),
        );
    }
    if (report.coverage.providersWithoutTps.length > 0) {
        notes.push(
            t('usage.session.coverage.noTps', {
                providers: listNames(report.coverage.providersWithoutTps),
            }),
        );
    }
    if (report.coverage.providersWithoutPerRequestCache.length > 0) {
        notes.push(
            t('usage.session.coverage.noPerRequestCache', {
                providers: listNames(report.coverage.providersWithoutPerRequestCache),
            }),
        );
    }
    if (report.coverage.unavailable > 0) {
        notes.push(
            t(
                report.coverage.unavailable === 1
                    ? 'usage.coverage.unavailableOne'
                    : 'usage.coverage.unavailableOther',
                { count: formatCount(report.coverage.unavailable, t.locale) },
            ),
        );
    }
    if (report.coverage.pendingPullRequests > 0) {
        const pullRequests = t(
            report.coverage.pendingPullRequests === 1
                ? 'usage.count.pullRequestOne'
                : 'usage.count.pullRequestOther',
            { count: formatCount(report.coverage.pendingPullRequests, t.locale) },
        );
        notes.push(t('usage.coverage.checkingPullRequests', { pullRequests }));
    }
    notes.push(t('usage.session.coverage.denominatorNote'));
    return notes;
}

export function isSessionReportUnpriced(report: SessionUsageReport): boolean {
    return (
        report.totals.tokens.total > 0 &&
        report.totals.cost.combinedCostUsd <= 0 &&
        report.coverage.unpricedModels.length > 0
    );
}
