import type { SessionUsageReport } from '@caxri/protocol';
import { formatBytes } from '@caxri/utils';

import { ReportCard } from '../../../components/report-card';
import {
    cellClass,
    numericCellClass,
    numericHeadClass,
    tableHeadClass,
} from '../../../components/report-table-classes';
import { HorizontalScrollArea } from '../../../components/scroll-fade';
import { useTranslation } from '../../../i18n';
import { formatCount } from '../../../lib/locale-format';
import { cn } from '../../../lib/utilities';
import { topCaption } from '../usage-metrics';

const MAX_VISIBLE_TOOLS = 20;

function ToolsTable({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const { tools } = report;
    const maxCalls = Math.max(1, ...tools.tools.map((row) => row.count));
    const byteCell = (value: string) =>
        tools.isOutputBytesAvailable ? value : <span className="text-muted">—</span>;
    const columns = [
        { key: 'tool', label: t('usage.session.tools.tool'), className: tableHeadClass },
        {
            key: 'calls',
            label: t('usage.session.tools.calls'),
            className: cn(numericHeadClass, 'w-28'),
        },
        {
            key: 'errors',
            label: t('usage.session.tools.errors'),
            className: cn(numericHeadClass, 'w-16'),
        },
        {
            key: 'outputBytes',
            label: t('usage.session.tools.outputBytes'),
            className: cn(numericHeadClass, 'w-24'),
        },
        {
            key: 'largeOutputs',
            label: t('usage.session.tools.largeOutputs'),
            className: cn(numericHeadClass, 'w-20'),
        },
    ];

    const truncationCaption = topCaption(t, MAX_VISIBLE_TOOLS, tools.tools.length);

    return (
        <div className="grid gap-1.5">
            {truncationCaption && (
                <div className="text-right text-[11px] text-muted">{truncationCaption}</div>
            )}
            <HorizontalScrollArea>
                <table className="w-full min-w-[34rem] table-fixed border-collapse">
                    <thead>
                        <tr>
                            {columns.map((column) => (
                                <th key={column.key} className={column.className}>
                                    {column.label}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {tools.tools.slice(0, MAX_VISIBLE_TOOLS).map((row) => (
                            <tr key={row.name}>
                                <td className={cellClass}>
                                    <span className="flex min-w-0 items-center gap-1.5">
                                        <span className="truncate font-mono text-[11px]">
                                            {row.name}
                                        </span>
                                        {row.isDirectWait && (
                                            <span className="inline-flex flex-none items-center rounded-sm border border-border bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-muted">
                                                {t('usage.session.tools.waitBadge')}
                                            </span>
                                        )}
                                    </span>
                                </td>
                                <td className={numericCellClass}>
                                    <span className="inline-flex items-center justify-end gap-2">
                                        <span
                                            aria-hidden="true"
                                            className="hidden h-1.5 w-12 overflow-hidden rounded-xs bg-elevated @sm:inline-block"
                                        >
                                            <span
                                                className="block h-full bg-chart/70"
                                                style={{
                                                    width: `${Math.max(6, (row.count / maxCalls) * 100)}%`,
                                                }}
                                            />
                                        </span>
                                        <span>{formatCount(row.count, t.locale)}</span>
                                    </span>
                                </td>
                                <td
                                    className={cn(
                                        numericCellClass,
                                        row.failedCount > 0
                                            ? 'font-medium text-danger'
                                            : 'text-muted',
                                    )}
                                >
                                    {formatCount(row.failedCount, t.locale)}
                                </td>
                                <td className={numericCellClass}>
                                    {byteCell(formatBytes(row.outputBytes))}
                                </td>
                                <td
                                    className={cn(
                                        numericCellClass,
                                        row.largeOutputCount === 0 && 'text-muted',
                                    )}
                                >
                                    {byteCell(formatCount(row.largeOutputCount, t.locale))}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </HorizontalScrollArea>
        </div>
    );
}

/**
 * Tool call, skill invocation, and output-size diagnostics for one Session. Keeps direct-wait call counts neutral so
 * operators inspect polling volume without treating deliberate waits as waste.
 */
export function ToolsCard({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const { tools } = report;

    return (
        <ReportCard
            title={t('usage.session.tools.title')}
            caption={
                tools.isAvailable
                    ? t('usage.session.tools.caption', {
                          calls: formatCount(tools.totalCalls, t.locale),
                          unique: formatCount(tools.uniqueTools, t.locale),
                      })
                    : t('usage.session.tools.captionUnavailable')
            }
        >
            {!tools.isAvailable ? (
                <p className="m-0 text-[12px] text-muted">{t('usage.session.tools.unavailable')}</p>
            ) : (
                <div className="grid gap-3">
                    {tools.skills.length > 0 && (
                        <div className="grid gap-1.5">
                            <div className="text-[11px] text-muted">
                                {t('usage.session.tools.skillsTitle', {
                                    count: formatCount(tools.skills.length, t.locale),
                                })}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {tools.skills.map((skill) => (
                                    <span
                                        key={skill.name}
                                        className="inline-flex items-center gap-1 rounded-sm border border-border bg-elevated px-2 py-0.5 font-mono text-[11px]"
                                    >
                                        <span>{skill.name}</span>
                                        <span className="text-muted tabular-nums">
                                            ×{formatCount(skill.count, t.locale)}
                                        </span>
                                    </span>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="flex flex-wrap gap-2 text-[11px] tabular-nums">
                        <span className="inline-flex items-center rounded-sm border border-border bg-elevated px-2 py-0.5 text-muted">
                            {t('usage.session.tools.pillCalls', {
                                count: formatCount(tools.totalCalls, t.locale),
                            })}
                        </span>
                        <span
                            className={cn(
                                'inline-flex items-center rounded-sm border border-border px-2 py-0.5',
                                tools.failedCalls > 0
                                    ? 'bg-warning-badge text-warning-badge-foreground'
                                    : 'bg-elevated text-muted',
                            )}
                        >
                            {t('usage.session.tools.pillErrors', {
                                count: formatCount(tools.failedCalls, t.locale),
                            })}
                        </span>
                        {tools.isOutputBytesAvailable && (
                            <>
                                <span className="inline-flex items-center rounded-sm border border-border bg-elevated px-2 py-0.5 text-muted">
                                    {t('usage.session.tools.pillOutputBytes', {
                                        size: formatBytes(tools.totalOutputBytes),
                                    })}
                                </span>
                                {tools.largeOutputCalls > 0 && (
                                    <span className="inline-flex items-center rounded-sm bg-warning-badge px-2 py-0.5 text-warning-badge-foreground">
                                        {t('usage.session.tools.pillLargeOutputs', {
                                            count: formatCount(tools.largeOutputCalls, t.locale),
                                        })}
                                    </span>
                                )}
                                {tools.largestOutput && tools.largestOutput.outputBytes > 0 && (
                                    <span className="inline-flex items-center rounded-sm border border-border bg-elevated px-2 py-0.5 text-muted">
                                        {t('usage.session.tools.pillLargestOutput', {
                                            tool: tools.largestOutput.tool,
                                            size: formatBytes(tools.largestOutput.outputBytes),
                                        })}
                                    </span>
                                )}
                            </>
                        )}
                        {tools.directWaitCalls > 0 && (
                            <span className="inline-flex items-center rounded-sm border border-border bg-elevated px-2 py-0.5 text-muted">
                                {t('usage.session.tools.pillDirectWaits', {
                                    count: formatCount(tools.directWaitCalls, t.locale),
                                })}
                            </span>
                        )}
                    </div>

                    {tools.tools.length === 0 ? (
                        <p className="m-0 text-[12px] text-muted">
                            {t('usage.session.tools.empty')}
                        </p>
                    ) : (
                        <ToolsTable report={report} />
                    )}
                </div>
            )}
        </ReportCard>
    );
}
