import { useState } from 'react';

import type { SessionUsageLoop, SessionUsageReport } from '@caxri/protocol';
import { formatTokens, formatUsd } from '@caxri/protocol';

import { ReportCard } from '../../../components/report-card';
import {
    cellClass,
    numericCellClass,
    numericHeadClass,
    tableHeadClass,
} from '../../../components/report-table-classes';
import { HorizontalScrollArea } from '../../../components/scroll-fade';
import { ToggleGroup, ToggleGroupItem } from '../../../components/ui/toggle-group';
import { Tooltip } from '../../../components/ui/tooltip';
import { useTranslation } from '../../../i18n';
import { formatCount } from '../../../lib/locale-format';
import { cn } from '../../../lib/utilities';
import { formatLoopDuration } from './format';

type LoopSort = 'chronological' | 'longest' | 'costliest';

function LoopSpotlight({
    label,
    loop,
    accentClass,
}: {
    label: string;
    loop: SessionUsageLoop;
    accentClass: string;
}) {
    const { t } = useTranslation();
    return (
        <div className="grid gap-1 rounded-sm border border-border bg-elevated/30 px-3 py-2 text-[11px]">
            <div className="flex items-center justify-between gap-2">
                <span className="text-muted">{label}</span>
                <span className={cn('font-mono font-semibold', accentClass)}>
                    {t('usage.session.loopTag', { index: loop.index })}
                </span>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 tabular-nums">
                <span className="text-[13px] font-semibold">
                    {formatLoopDuration(loop.durationMs, t)}
                </span>
                <span className="text-muted">
                    {t('usage.session.loops.spotlightMeta', {
                        steps: formatCount(loop.steps, t.locale),
                        calls: formatCount(loop.toolCalls, t.locale),
                        cost: formatUsd(loop.costUsd),
                    })}
                </span>
            </div>
        </div>
    );
}

/**
 * Execution duration and loop explorer: spotlights the longest and costliest loops, charts loop durations, and offers a
 * sortable table of loop rounds.
 */
export function LoopsCard({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const { execution } = report;
    const [sort, setSort] = useState<LoopSort>('chronological');
    const maxDuration = Math.max(1, ...execution.loops.map((loop) => loop.durationMs));

    const sortedLoops =
        sort === 'longest'
            ? execution.loops.toSorted((a, b) => b.durationMs - a.durationMs)
            : sort === 'costliest'
              ? execution.loops.toSorted((a, b) => b.costUsd - a.costUsd)
              : execution.loops;
    const visibleLoops = sortedLoops.slice(0, 12);

    return (
        <ReportCard
            title={t('usage.session.loops.title')}
            caption={
                execution.totalLoops > 0
                    ? t('usage.session.loops.caption', {
                          loops: formatCount(execution.totalLoops, t.locale),
                          avg: formatLoopDuration(execution.avgLoopMs, t),
                      })
                    : undefined
            }
        >
            {execution.loops.length === 0 ? (
                <p className="m-0 text-[12px] text-muted">{t('usage.session.loops.empty')}</p>
            ) : (
                <div className="grid gap-3">
                    {(execution.longestLoop ?? execution.costliestLoop) && (
                        <div className="grid gap-2 @2xl:grid-cols-2">
                            {execution.longestLoop && (
                                <LoopSpotlight
                                    label={t('usage.session.loops.longest')}
                                    loop={execution.longestLoop}
                                    accentClass="text-warning"
                                />
                            )}
                            {execution.costliestLoop && (
                                <LoopSpotlight
                                    label={t('usage.session.loops.costliest')}
                                    loop={execution.costliestLoop}
                                    accentClass="text-accent"
                                />
                            )}
                        </div>
                    )}

                    <div
                        className="flex h-16 items-end gap-1 rounded-sm bg-elevated/40 p-1"
                        role="img"
                        aria-label={t('usage.session.loops.chartLabel')}
                    >
                        {execution.loops.map((loop) => {
                            const isLongest = execution.longestLoop?.index === loop.index;
                            const isCostliest = execution.costliestLoop?.index === loop.index;
                            const heightPct = Math.max(8, (loop.durationMs / maxDuration) * 100);
                            return (
                                <Tooltip
                                    key={loop.index}
                                    content={t('usage.session.loops.barTooltip', {
                                        index: loop.index,
                                        duration: formatLoopDuration(loop.durationMs, t),
                                        steps: formatCount(loop.steps, t.locale),
                                        calls: formatCount(loop.toolCalls, t.locale),
                                        tokens: formatTokens(loop.tokens),
                                        cost: formatUsd(loop.costUsd),
                                    })}
                                >
                                    <div className="flex h-full flex-1 items-end">
                                        <div
                                            className={cn(
                                                'w-full rounded-t-xs',
                                                isLongest
                                                    ? 'bg-warning'
                                                    : isCostliest
                                                      ? 'bg-accent'
                                                      : 'bg-chart/70',
                                            )}
                                            style={{ height: `${heightPct}%` }}
                                        />
                                    </div>
                                </Tooltip>
                            );
                        })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <ToggleGroup
                            aria-label={t('usage.session.loops.sortLabel')}
                            value={[sort]}
                            onValueChange={(next: LoopSort[]) => {
                                if (next[0]) setSort(next[0]);
                            }}
                        >
                            <ToggleGroupItem value="chronological">
                                {t('usage.session.loops.sortOrder')}
                            </ToggleGroupItem>
                            <ToggleGroupItem value="longest">
                                {t('usage.session.loops.sortLongest')}
                            </ToggleGroupItem>
                            <ToggleGroupItem value="costliest">
                                {t('usage.session.loops.sortCostliest')}
                            </ToggleGroupItem>
                        </ToggleGroup>
                        {(execution.isLoopsTruncated ||
                            sortedLoops.length > visibleLoops.length) && (
                            <span className="text-[11px] text-muted">
                                {t('usage.topCaption', {
                                    shown: visibleLoops.length,
                                    total: execution.totalLoops,
                                })}
                            </span>
                        )}
                    </div>

                    <HorizontalScrollArea>
                        <table className="w-full min-w-[38rem] table-fixed border-collapse">
                            <thead>
                                <tr>
                                    <th className={cn(tableHeadClass, 'w-36')}>
                                        {t('usage.session.loops.round')}
                                    </th>
                                    <th className={tableHeadClass}>{t('usage.models.model')}</th>
                                    <th className={cn(numericHeadClass, 'w-20')}>
                                        {t('usage.session.loops.duration')}
                                    </th>
                                    <th className={cn(numericHeadClass, 'w-16')}>
                                        {t('usage.session.loops.steps')}
                                    </th>
                                    <th className={cn(numericHeadClass, 'w-16')}>
                                        {t('usage.session.loops.tools')}
                                    </th>
                                    <th className={cn(numericHeadClass, 'w-20')}>
                                        {t('usage.tokens')}
                                    </th>
                                    <th className={cn(numericHeadClass, 'w-20')}>
                                        {t('usage.cost.title')}
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {visibleLoops.map((loop) => (
                                    <tr key={loop.index}>
                                        <td className={cellClass}>
                                            <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px]">
                                                <span className="flex-none">
                                                    {t('usage.session.loopTag', {
                                                        index: loop.index,
                                                    })}
                                                </span>
                                                {execution.longestLoop?.index === loop.index && (
                                                    <span className="inline-flex flex-none items-center rounded-sm bg-warning-badge px-1.5 py-0.5 text-[10px] font-medium text-warning-badge-foreground">
                                                        {t('usage.session.loops.longestTag')}
                                                    </span>
                                                )}
                                            </span>
                                        </td>
                                        <td
                                            className={cn(
                                                cellClass,
                                                'truncate font-mono text-[11px] text-muted',
                                            )}
                                        >
                                            {loop.model ?? '—'}
                                        </td>
                                        <td className={numericCellClass}>
                                            {formatLoopDuration(loop.durationMs, t)}
                                        </td>
                                        <td className={numericCellClass}>
                                            {formatCount(loop.steps, t.locale)}
                                        </td>
                                        <td className={numericCellClass}>
                                            {formatCount(loop.toolCalls, t.locale)}
                                        </td>
                                        <td className={numericCellClass}>
                                            {formatTokens(loop.tokens)}
                                        </td>
                                        <td className={numericCellClass}>
                                            {formatUsd(loop.costUsd)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </HorizontalScrollArea>
                </div>
            )}
        </ReportCard>
    );
}
