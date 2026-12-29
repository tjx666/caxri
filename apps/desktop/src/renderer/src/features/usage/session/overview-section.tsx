import type { SessionUsageReport } from '@caxri/protocol';
import { formatPercent, formatTokens, formatUsd } from '@caxri/protocol';

import { ReportCard, StatTile } from '../../../components/report-card';
import { Tooltip } from '../../../components/ui/tooltip';
import { useTranslation } from '../../../i18n';
import { formatCount } from '../../../lib/locale-format';
import { localizedDuration } from '../../../lib/usage-format';
import { cn } from '../../../lib/utilities';
import { countLabel } from '../usage-metrics';
import {
    formatStepCount,
    isSessionReportUnpriced,
    sessionCostSegments,
    sessionHighlightFacts,
} from './format';

type Translate = ReturnType<typeof useTranslation>['t'];

interface SessionKpiItem {
    label: string;
    value: string | undefined;
    detail: string | undefined;
}

function buildCostDetail(t: Translate, report: SessionUsageReport): string {
    const { totals, delegated, coverage } = report;
    if (delegated.costUsd > 0) {
        return t('usage.session.kpi.costWithDelegated', {
            own: formatUsd(totals.cost.ownCostUsd),
            delegated: formatUsd(delegated.costUsd),
        });
    }
    if (totals.cost.cacheSavingsUsd > 0) {
        return t('usage.cost.cacheSavings', { savings: formatUsd(totals.cost.cacheSavingsUsd) });
    }
    if (coverage.unpricedModels.length > 0) {
        return t('usage.cost.partialModels', {
            models: countLabel(t, coverage.unpricedModels.length, 'model'),
        });
    }
    return t('usage.session.kpi.listPriceEstimate');
}

function buildSessionKpis(t: Translate, report: SessionUsageReport): SessionKpiItem[] {
    const { totals, execution, cache, tools, delegated } = report;
    const isUnpriced = isSessionReportUnpriced(report);
    const hasDelegated = delegated.costUsd > 0;
    const costValue = isUnpriced
        ? t('usage.cost.noPrice')
        : formatUsd(hasDelegated ? totals.cost.combinedCostUsd : totals.cost.ownCostUsd);
    const executionDetails = [
        execution.wallMs > 0
            ? t('usage.session.kpi.wallSpan', { duration: localizedDuration(execution.wallMs, t) })
            : undefined,
        execution.generationMs !== undefined && execution.generationMs > 0
            ? t('usage.session.kpi.generationTime', {
                  duration: localizedDuration(execution.generationMs, t),
              })
            : undefined,
    ]
        .filter(Boolean)
        .join(' · ');

    return [
        { label: t('usage.kpi.cost'), value: costValue, detail: buildCostDetail(t, report) },
        {
            label: t('usage.tokens'),
            value: formatTokens(totals.tokens.total),
            detail: t('usage.session.kpi.tokenSplit', {
                input: formatTokens(
                    totals.tokens.input + totals.tokens.cacheRead + totals.tokens.cacheWrite,
                ),
                output: formatTokens(totals.tokens.output),
            }),
        },
        {
            label: t('usage.session.kpi.activeTime'),
            value: localizedDuration(execution.activeMs, t),
            detail: executionDetails || undefined,
        },
        {
            label: t('usage.session.kpi.loops'),
            value:
                execution.totalLoops > 0 ? formatCount(execution.totalLoops, t.locale) : undefined,
            detail:
                execution.totalLoops > 0
                    ? t('usage.session.kpi.loopDetail', {
                          steps: formatStepCount(execution.totalSteps, t),
                          avg: execution.avgStepsPerLoop.toFixed(1),
                      })
                    : t('usage.session.kpi.noLoops'),
        },
        {
            label: t('usage.session.kpi.toolsAndSkills'),
            value: tools.isAvailable ? formatCount(tools.totalCalls, t.locale) : undefined,
            detail: tools.isAvailable
                ? t('usage.session.kpi.toolDetail', {
                      skills: formatCount(tools.skills.length, t.locale),
                      errors: formatCount(tools.failedCalls, t.locale),
                  })
                : t('usage.session.kpi.noToolTranscript'),
        },
        {
            label: t('usage.session.kpi.cacheReadShare'),
            value: totals.tokens.total > 0 ? formatPercent(cache.hitRate) : undefined,
            detail: [
                t('usage.session.kpi.ofPromptTokens'),
                cache.isPerRequestAvailable
                    ? t('usage.session.kpi.cacheDetail', {
                          misses: formatCount(cache.misses, t.locale),
                          compactions: formatCount(cache.compactions, t.locale),
                      })
                    : t('usage.session.kpi.compactionsOnly', {
                          compactions: formatCount(cache.compactions, t.locale),
                      }),
            ].join(' · '),
        },
    ];
}

function SessionKpiTiles({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const items = buildSessionKpis(t, report);
    return (
        <div className="grid grid-cols-1 gap-2 @xs:grid-cols-2 @xl:grid-cols-3 @5xl:grid-cols-6">
            {items.map((item) => (
                <StatTile
                    key={item.label}
                    label={item.label}
                    value={item.value}
                    detail={item.detail}
                />
            ))}
        </div>
    );
}

function CostBreakdownCard({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const { cost } = report.totals;
    const segments = sessionCostSegments(cost);
    const hasLongOrPriority = cost.longContextTokens > 0 || cost.priorityTokens > 0;
    return (
        <ReportCard
            title={t('usage.session.cost.title')}
            caption={
                cost.cacheSavingsUsd > 0
                    ? t('usage.cost.cacheSavings', { savings: formatUsd(cost.cacheSavingsUsd) })
                    : t('usage.caption.priceBasis')
            }
        >
            {segments.length === 0 ? (
                <p className="m-0 text-[12px] text-muted">{t('usage.session.cost.empty')}</p>
            ) : (
                <div className="grid gap-3">
                    <div
                        className="flex h-3 w-full overflow-hidden rounded-sm bg-elevated"
                        role="img"
                        aria-label={t('usage.session.cost.barLabel')}
                    >
                        {segments.map((segment) => (
                            <Tooltip
                                key={segment.key}
                                content={`${t(segment.labelKey)} · ${formatUsd(segment.usd)} (${formatPercent(segment.share)})`}
                            >
                                <div
                                    className={cn('h-full transition-all', segment.barClass)}
                                    style={{ width: `${Math.max(2, segment.share * 100)}%` }}
                                />
                            </Tooltip>
                        ))}
                    </div>
                    <div className="grid gap-1.5">
                        {segments.map((segment) => (
                            <div
                                key={segment.key}
                                className="flex items-center justify-between gap-2 text-[12px]"
                            >
                                <span className="flex min-w-0 items-center gap-2">
                                    <span
                                        aria-hidden="true"
                                        className={cn(
                                            'size-2 flex-none rounded-xs',
                                            segment.swatchClass,
                                        )}
                                    />
                                    <span className="truncate text-muted">
                                        {t(segment.labelKey)}
                                    </span>
                                </span>
                                <span className="flex-none tabular-nums">
                                    <span className="font-medium">{formatUsd(segment.usd)}</span>{' '}
                                    <span className="text-[11px] text-muted">
                                        {formatPercent(segment.share)}
                                    </span>
                                </span>
                            </div>
                        ))}
                    </div>
                    {hasLongOrPriority ||
                    (cost.cacheMissRewriteUsd !== undefined && cost.cacheMissRewriteUsd > 0) ? (
                        <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-border pt-2 text-[11px] text-muted tabular-nums">
                            {cost.cacheMissRewriteUsd !== undefined &&
                                cost.cacheMissRewriteUsd > 0 && (
                                    <span>
                                        {t('usage.session.cost.rewriteWeight', {
                                            cost: formatUsd(cost.cacheMissRewriteUsd),
                                        })}
                                    </span>
                                )}
                            {cost.longContextTokens > 0 && (
                                <span>
                                    {t('usage.session.cost.longContext', {
                                        tokens: formatTokens(cost.longContextTokens),
                                    })}
                                </span>
                            )}
                            {cost.priorityTokens > 0 && (
                                <span>
                                    {t('usage.session.cost.priority', {
                                        tokens: formatTokens(cost.priorityTokens),
                                    })}
                                </span>
                            )}
                        </div>
                    ) : null}
                </div>
            )}
        </ReportCard>
    );
}

/**
 * Top overview band for the dedicated single-Session Usage page: 6 KPI tiles, stacked cost breakdown, and highlights.
 */
export function OverviewSection({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const facts = sessionHighlightFacts(t, report);
    return (
        <div className="grid gap-3">
            <SessionKpiTiles report={report} />
            <div className="grid gap-3 @3xl:grid-cols-2">
                <CostBreakdownCard report={report} />
                <ReportCard title={t('usage.insights.title')}>
                    {facts.length === 0 ? (
                        <p className="m-0 text-[12px] text-muted">{t('usage.insights.empty')}</p>
                    ) : (
                        <ul className="m-0 grid list-disc gap-1.5 pl-4 text-[12px] leading-[1.5]">
                            {facts.map((fact) => (
                                <li key={fact}>{fact}</li>
                            ))}
                        </ul>
                    )}
                </ReportCard>
            </div>
        </div>
    );
}
