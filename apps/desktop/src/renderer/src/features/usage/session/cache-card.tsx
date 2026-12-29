import type { SessionUsageCacheBreak, SessionUsageReport } from '@caxri/protocol';
import { formatPercent, formatTokens, formatUsd } from '@caxri/protocol';

import { ReportCard } from '../../../components/report-card';
import { Tooltip } from '../../../components/ui/tooltip';
import { useChartKeyboardCursor } from '../../../hooks/use-chart-keyboard-cursor';
import { useTranslation } from '../../../i18n';
import { CHART_CURSOR_CLASS } from '../../../lib/chart-cursor';
import { formatCount } from '../../../lib/locale-format';
import { localizedDuration } from '../../../lib/usage-format';
import { cn } from '../../../lib/utilities';
import { displayModelName, formatCacheTtl } from '../usage-presentation';
import { formatClockTime, sessionCacheBreakCauseKey, sessionContextBucketLabel } from './format';

const MAX_VISIBLE_BREAKS = 12;

function ContextDistributionStrip({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const { cache } = report;
    const totalCalls = cache.contextBuckets.reduce((sum, item) => sum + item.calls, 0);
    const bucketKeyboard = useChartKeyboardCursor(
        { kind: 'linear', count: cache.contextBuckets.length },
        'cache-context-buckets',
    );
    if (totalCalls === 0) return null;
    const maxCalls = Math.max(0, ...cache.contextBuckets.map((item) => item.calls));
    const bucketTooltip = (bucket: (typeof cache.contextBuckets)[number]) => {
        const share = totalCalls > 0 ? bucket.calls / totalCalls : 0;
        return t('usage.session.cache.bucketTooltip', {
            bucket: sessionContextBucketLabel(bucket.bucket),
            calls: formatCount(bucket.calls, t.locale),
            share: formatPercent(share),
            tokens: formatTokens(bucket.inputTokens),
        });
    };
    const cursorBucket =
        bucketKeyboard.cursor === undefined
            ? undefined
            : cache.contextBuckets[bucketKeyboard.cursor];
    const cursorText = cursorBucket ? bucketTooltip(cursorBucket) : undefined;

    return (
        <div className="grid gap-2 border-t border-border pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                <span>{cursorText ?? t('usage.session.cache.contextBucketsTitle')}</span>
                <span className="flex flex-wrap items-center gap-2 tabular-nums">
                    {cache.peakContextTokens > 0 && (
                        <span>
                            {t('usage.session.cache.peakContext', {
                                tokens: formatTokens(cache.peakContextTokens),
                            })}
                        </span>
                    )}
                    {cache.gte180kCalls > 0 && (
                        <span className="inline-flex items-center rounded-sm border border-border bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-muted">
                            {t('usage.session.cache.gte180k', {
                                count: formatCount(cache.gte180kCalls, t.locale),
                            })}
                        </span>
                    )}
                    {cache.gte200kCalls > 0 && (
                        <span className="inline-flex items-center rounded-sm bg-warning-badge px-1.5 py-0.5 text-[10px] font-medium text-warning-badge-foreground">
                            {t('usage.session.cache.gte200k', {
                                count: formatCount(cache.gte200kCalls, t.locale),
                            })}
                        </span>
                    )}
                </span>
            </div>
            <div
                aria-label={t('usage.session.cache.contextBucketsTitle')}
                className="grid grid-cols-5 gap-2 rounded-sm focus-visible:outline focus-visible:outline-accent"
                role="img"
                tabIndex={0}
                onBlur={bucketKeyboard.onBlur}
                onKeyDown={bucketKeyboard.onKeyDown}
            >
                {cache.contextBuckets.map((bucket, index) => {
                    const barHeight =
                        maxCalls > 0 && bucket.calls > 0
                            ? Math.max(8, (bucket.calls / maxCalls) * 100)
                            : 0;
                    return (
                        <Tooltip key={bucket.bucket} content={bucketTooltip(bucket)}>
                            <div
                                className={cn(
                                    'grid gap-1 rounded-sm text-center',
                                    index === bucketKeyboard.cursor && CHART_CURSOR_CLASS,
                                )}
                            >
                                <div className="flex h-12 items-end rounded-sm bg-elevated px-1">
                                    {barHeight > 0 && (
                                        <div
                                            className={cn(
                                                'w-full rounded-t-xs',
                                                bucket.bucket === 'gte_192k'
                                                    ? 'bg-warning/80'
                                                    : 'bg-chart/70',
                                            )}
                                            style={{ height: `${barHeight}%` }}
                                        />
                                    )}
                                </div>
                                <span className="text-[11px] font-medium tabular-nums">
                                    {sessionContextBucketLabel(bucket.bucket)}
                                </span>
                                <span className="text-[10px] text-muted tabular-nums">
                                    {formatCount(bucket.calls, t.locale)}
                                </span>
                            </div>
                        </Tooltip>
                    );
                })}
            </div>
            <span className="sr-only" aria-live="polite">
                {cursorText}
            </span>
        </div>
    );
}

function cacheBreakCauseClass(kind: SessionUsageCacheBreak['kind']): string {
    if (kind === 'compaction')
        return 'inline-flex items-center rounded-sm border border-border bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-muted';
    if (kind === 'ttl')
        return 'inline-flex items-center rounded-sm bg-warning-badge px-1.5 py-0.5 text-[10px] font-medium text-warning-badge-foreground';
    return 'inline-flex items-center rounded-sm bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-foreground';
}

function cacheBreakModelSwitch(
    item: SessionUsageCacheBreak,
): { label: string; rawLabel: string; hasAlias: boolean } | undefined {
    if (!item.fromModel || !item.toModel) return undefined;
    const fromPrimary = displayModelName(item.fromModel, item.fromResolvedModel);
    const toPrimary = displayModelName(item.toModel, item.toResolvedModel);
    return {
        label: `${fromPrimary} → ${toPrimary}`,
        rawLabel: `${item.fromModel} → ${item.toModel}`,
        hasAlias: fromPrimary !== item.fromModel || toPrimary !== item.toModel,
    };
}

function CacheBreakRow({ item, timeZone }: { item: SessionUsageCacheBreak; timeZone: string }) {
    const { t } = useTranslation();
    const modelSwitch = cacheBreakModelSwitch(item);
    return (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border px-2.5 py-1.5 text-[11px]">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="font-mono text-muted tabular-nums">
                    {formatClockTime(item.at, timeZone, t.locale)}
                </span>
                {item.loopIndex !== undefined && (
                    <span className="inline-flex items-center rounded-sm border border-border bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-muted">
                        {t('usage.session.loopTag', { index: item.loopIndex })}
                    </span>
                )}
                <span className={cacheBreakCauseClass(item.kind)}>
                    {t(sessionCacheBreakCauseKey(item.kind))}
                </span>
                {modelSwitch && (
                    <Tooltip content={modelSwitch.rawLabel} disabled={!modelSwitch.hasAlias}>
                        <span className="truncate font-mono text-muted">{modelSwitch.label}</span>
                    </Tooltip>
                )}
                {item.idleMs > 0 && item.kind === 'ttl' && (
                    <span className="text-muted">
                        {t('usage.session.cacheBreak.idle', {
                            duration: localizedDuration(item.idleMs, t),
                        })}
                    </span>
                )}
            </div>
            <div className="flex flex-none items-center gap-2 tabular-nums">
                <span className="text-muted">
                    {t('usage.session.cacheBreak.keptExpected', {
                        kept: formatTokens(item.kept),
                        expected: formatTokens(item.expected),
                    })}
                </span>
                {item.rewritten > 0 && (
                    <span className="font-medium">
                        {item.rewriteUsd !== undefined && item.rewriteUsd > 0
                            ? t('usage.session.cacheBreak.rewrittenWithUsd', {
                                  tokens: formatTokens(item.rewritten),
                                  cost: formatUsd(item.rewriteUsd),
                              })
                            : t('usage.session.cacheBreak.rewritten', {
                                  tokens: formatTokens(item.rewritten),
                              })}
                    </span>
                )}
            </div>
        </div>
    );
}

/**
 * Prompt-cache timeline, break locator ("Where cache broke"), and request-level context-size distribution buckets.
 * Falls back honestly to peak context + compaction count when providers omit per-request cache records.
 */
export function CacheCard({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const { cache, timeZone } = report;
    const timelineKeyboard = useChartKeyboardCursor(
        { kind: 'linear', count: cache.points.length },
        'cache-timeline',
    );
    const maxPrompt = Math.max(
        1,
        ...cache.points.map((point) => point.read + point.write + point.input),
    );
    const pointTooltip = (point: (typeof cache.points)[number]) =>
        [
            formatClockTime(point.at, timeZone, t.locale),
            point.loopIndex ? t('usage.session.loopTag', { index: point.loopIndex }) : undefined,
            point.model,
            t('usage.session.cache.pointTooltip', {
                read: formatTokens(point.read),
                write: formatTokens(point.write),
                input: formatTokens(point.input),
            }),
            point.breakKind ? t(sessionCacheBreakCauseKey(point.breakKind)) : undefined,
        ]
            .filter(Boolean)
            .join(' · ');
    const cursorPoint =
        timelineKeyboard.cursor === undefined ? undefined : cache.points[timelineKeyboard.cursor];
    const timelineCursorText = cursorPoint ? pointTooltip(cursorPoint) : undefined;
    const baseCaption = cache.isPerRequestAvailable
        ? t('usage.session.cache.caption', {
              rate: formatPercent(cache.hitRate),
              misses: formatCount(cache.misses, t.locale),
              compactions: formatCount(cache.compactions, t.locale),
          })
        : t('usage.session.cache.captionUnavailable');
    const caption =
        timelineCursorText ??
        [
            baseCaption,
            cache.cacheTtl
                ? t('usage.session.cache.ttlCaption', { ttl: formatCacheTtl(t, cache.cacheTtl) })
                : undefined,
        ]
            .filter(Boolean)
            .join(' · ');

    return (
        <ReportCard title={t('usage.session.cache.title')} caption={caption}>
            {!cache.isPerRequestAvailable ? (
                <div className="grid gap-2 text-[12px] text-muted">
                    <p className="m-0">{t('usage.session.cache.unavailableDescription')}</p>
                    <div className="flex flex-wrap gap-3 text-[11px] tabular-nums">
                        {cache.peakContextTokens > 0 && (
                            <span>
                                {t('usage.session.cache.peakContext', {
                                    tokens: formatTokens(cache.peakContextTokens),
                                })}
                            </span>
                        )}
                        <span>
                            {t('usage.session.kpi.compactionsOnly', {
                                compactions: formatCount(cache.compactions, t.locale),
                            })}
                        </span>
                    </div>
                </div>
            ) : (
                <div className="grid gap-3">
                    {cache.points.length > 0 && (
                        <div className="grid gap-1.5">
                            <div
                                className="flex h-24 items-end gap-px rounded-sm bg-elevated/40 p-1 focus-visible:outline focus-visible:outline-accent"
                                role="img"
                                aria-label={t('usage.session.cache.timelineLabel')}
                                tabIndex={0}
                                onBlur={timelineKeyboard.onBlur}
                                onKeyDown={timelineKeyboard.onKeyDown}
                            >
                                {cache.points.map((point, index) => {
                                    const prompt = point.read + point.write + point.input;
                                    const totalPct = Math.max(4, (prompt / maxPrompt) * 100);
                                    const readPct = prompt > 0 ? (point.read / prompt) * 100 : 0;
                                    const writePct = prompt > 0 ? (point.write / prompt) * 100 : 0;
                                    const inputPct = Math.max(0, 100 - readPct - writePct);
                                    const hasBreak = Boolean(point.breakKind);
                                    const tooltip = pointTooltip(point);
                                    const pointKey = `${point.at}-${point.provider}-${point.model ?? ''}-${point.loopIndex ?? ''}-${point.breakKind ?? ''}-${point.read}-${point.write}-${point.input}-${point.output}`;
                                    return (
                                        <Tooltip key={pointKey} content={tooltip}>
                                            <div
                                                className={cn(
                                                    'flex h-full flex-1 flex-col items-stretch justify-end rounded-xs',
                                                    index === timelineKeyboard.cursor &&
                                                        CHART_CURSOR_CLASS,
                                                )}
                                            >
                                                {hasBreak && (
                                                    <div
                                                        aria-hidden="true"
                                                        className={cn(
                                                            'mb-0.5 h-1 w-full rounded-xs',
                                                            point.breakKind === 'compaction'
                                                                ? 'bg-merged'
                                                                : 'bg-danger',
                                                        )}
                                                    />
                                                )}
                                                <div
                                                    className="flex w-full flex-col overflow-hidden rounded-t-xs"
                                                    style={{ height: `${totalPct}%` }}
                                                >
                                                    {inputPct > 0 && (
                                                        <div
                                                            className="bg-muted/80"
                                                            style={{ height: `${inputPct}%` }}
                                                        />
                                                    )}
                                                    {writePct > 0 && (
                                                        <div
                                                            className="bg-warning/85"
                                                            style={{ height: `${writePct}%` }}
                                                        />
                                                    )}
                                                    {readPct > 0 && (
                                                        <div
                                                            className="bg-success/80"
                                                            style={{ height: `${readPct}%` }}
                                                        />
                                                    )}
                                                </div>
                                            </div>
                                        </Tooltip>
                                    );
                                })}
                            </div>
                            <span className="sr-only" aria-live="polite">
                                {timelineCursorText}
                            </span>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                                <div className="flex flex-wrap items-center gap-3">
                                    <span className="flex items-center gap-1">
                                        <span className="size-2 rounded-xs bg-success/80" />
                                        {t('usage.session.cache.legendRead')}
                                    </span>
                                    <span className="flex items-center gap-1">
                                        <span className="size-2 rounded-xs bg-warning/85" />
                                        {t('usage.session.cache.legendWrite')}
                                    </span>
                                    <span className="flex items-center gap-1">
                                        <span className="size-2 rounded-xs bg-muted/80" />
                                        {t('usage.session.cache.legendUncached')}
                                    </span>
                                    {cache.breaks.length > 0 && (
                                        <>
                                            <span className="flex items-center gap-1">
                                                <span className="size-2 rounded-xs bg-danger" />
                                                {t('usage.session.cache.legendBreak')}
                                            </span>
                                            <span className="flex items-center gap-1">
                                                <span className="size-2 rounded-xs bg-merged" />
                                                {t('usage.session.cache.legendCompaction')}
                                            </span>
                                        </>
                                    )}
                                </div>
                                {cache.isHistoryTruncated && (
                                    <span>{t('usage.session.cache.truncated')}</span>
                                )}
                            </div>
                        </div>
                    )}

                    <ContextDistributionStrip report={report} />

                    <div className="grid gap-1.5 border-t border-border pt-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                            <span className="flex flex-wrap items-center gap-1.5">
                                <span>{t('usage.session.cache.breaksTitle')}</span>
                                {cache.breaks.length > MAX_VISIBLE_BREAKS && (
                                    <>
                                        <span aria-hidden="true">·</span>
                                        <span>
                                            {t('usage.session.cache.latestBreaks', {
                                                shown: MAX_VISIBLE_BREAKS,
                                                total: formatCount(cache.breaks.length, t.locale),
                                            })}
                                        </span>
                                    </>
                                )}
                            </span>
                            {cache.missTokens > 0 && (
                                <span className="tabular-nums">
                                    {t('usage.session.cache.totalRewrite', {
                                        tokens: formatTokens(cache.missTokens),
                                        cost: formatUsd(cache.missUsd),
                                    })}
                                </span>
                            )}
                        </div>
                        {cache.breaks.length === 0 ? (
                            <p className="m-0 text-[12px] text-muted">
                                {t('usage.session.cache.noBreaks')}
                            </p>
                        ) : (
                            <div className="grid gap-1.5">
                                {cache.breaks
                                    .toReversed()
                                    .slice(0, MAX_VISIBLE_BREAKS)
                                    .map((item) => (
                                        <CacheBreakRow
                                            key={`${item.at}-${item.kind}-${item.index}`}
                                            item={item}
                                            timeZone={timeZone}
                                        />
                                    ))}
                            </div>
                        )}
                    </div>
                </div>
            )}
        </ReportCard>
    );
}
