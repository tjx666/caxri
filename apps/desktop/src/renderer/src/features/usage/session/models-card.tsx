import type { SessionUsageReport } from '@caxri/protocol';
import { formatTokens, formatUsd } from '@caxri/protocol';

import { ReportCard } from '../../../components/report-card';
import {
    cellClass,
    numericCellClass,
    numericHeadClass,
    tableHeadClass,
} from '../../../components/report-table-classes';
import { HorizontalScrollArea } from '../../../components/scroll-fade';
import { Tooltip } from '../../../components/ui/tooltip';
import { useTranslation } from '../../../i18n';
import { AgentIdentityIcon } from '../../../icons/agents/agent-identity-icon';
import { formatCount } from '../../../lib/locale-format';
import { cn } from '../../../lib/utilities';
import { countLabel } from '../usage-metrics';
import { UsageModelName } from '../usage-model-name';
import { formatCacheTtl, formatCacheTtlTooltip } from '../usage-presentation';
import { formatTps, formatTtft, hasValidTtft, visibleSessionModels } from './format';

/**
 * Per-model breakdown showing requests, input/output/cache tokens, weighted TPS (with peak on hover), p50/avg TTFT, and
 * estimated API cost. Unsupported speed metrics render honestly as a dash placeholder.
 */
export function ModelsCard({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const models = visibleSessionModels(report.models);
    return (
        <ReportCard
            title={t('usage.session.models.title')}
            caption={countLabel(t, models.length, 'model')}
        >
            {models.length === 0 ? (
                <p className="m-0 text-[12px] text-muted">{t('usage.models.empty')}</p>
            ) : (
                <HorizontalScrollArea>
                    <table className="w-full min-w-[48rem] table-fixed border-collapse">
                        <thead>
                            <tr>
                                <th className={tableHeadClass}>{t('usage.models.model')}</th>
                                <th className={cn(numericHeadClass, 'w-16')}>
                                    {t('usage.session.models.requests')}
                                </th>
                                <th className={cn(numericHeadClass, 'w-16')}>
                                    {t('usage.models.input')}
                                </th>
                                <th className={cn(numericHeadClass, 'w-16')}>
                                    {t('usage.models.output')}
                                </th>
                                <th className={cn(numericHeadClass, 'w-16')}>
                                    {t('usage.models.cache')}
                                </th>
                                <th className={cn(numericHeadClass, 'w-20')}>
                                    {t('usage.session.models.cacheTtl')}
                                </th>
                                <th className={cn(numericHeadClass, 'w-20')}>
                                    <Tooltip content={t('usage.session.models.tpsHeaderTooltip')}>
                                        <span className="cursor-default">
                                            {t('usage.session.models.tps')}
                                        </span>
                                    </Tooltip>
                                </th>
                                <th className={cn(numericHeadClass, 'w-16')}>
                                    <Tooltip content={t('usage.session.models.ttftHeaderTooltip')}>
                                        <span className="cursor-default">
                                            {t('usage.session.models.ttft')}
                                        </span>
                                    </Tooltip>
                                </th>
                                <th className={cn(numericHeadClass, 'w-16')}>
                                    {t('usage.cost.title')}
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {models.map((row) => {
                                const tpsLabel = formatTps(row.tps);
                                const isTtftValid = hasValidTtft(row);
                                const ttftLabel = formatTtft(row.p50TtftMs ?? row.avgTtftMs);
                                return (
                                    <tr key={`${row.provider}:${row.model}`}>
                                        <td className={cellClass}>
                                            <span className="flex min-w-0 items-center gap-2">
                                                <AgentIdentityIcon
                                                    identity={row.provider}
                                                    size={12}
                                                />
                                                <UsageModelName
                                                    model={row.model}
                                                    resolvedModel={row.resolvedModel}
                                                    unitPrice={row.unitPrice}
                                                />
                                            </span>
                                        </td>
                                        <td className={numericCellClass}>
                                            {row.requests > 0
                                                ? formatCount(row.requests, t.locale)
                                                : '—'}
                                        </td>
                                        <td className={numericCellClass}>
                                            {formatTokens(row.tokens.input)}
                                        </td>
                                        <td className={numericCellClass}>
                                            {formatTokens(row.tokens.output)}
                                        </td>
                                        <td className={numericCellClass}>
                                            {formatTokens(
                                                row.tokens.cacheRead + row.tokens.cacheWrite,
                                            )}
                                        </td>
                                        <td className={numericCellClass}>
                                            {row.cacheTtl ? (
                                                <Tooltip
                                                    content={formatCacheTtlTooltip(t, row.cacheTtl)}
                                                >
                                                    <span className="cursor-default whitespace-nowrap">
                                                        {formatCacheTtl(t, row.cacheTtl)}
                                                    </span>
                                                </Tooltip>
                                            ) : (
                                                <span className="text-muted">—</span>
                                            )}
                                        </td>
                                        <td className={numericCellClass}>
                                            {row.tps !== undefined ? (
                                                <Tooltip
                                                    content={t('usage.session.models.tpsTooltip', {
                                                        avg: formatTps(row.tps),
                                                        peak: formatTps(row.peakTps),
                                                        samples: formatCount(
                                                            row.tpsSamples,
                                                            t.locale,
                                                        ),
                                                    })}
                                                >
                                                    <span className="cursor-default">
                                                        {tpsLabel}
                                                    </span>
                                                </Tooltip>
                                            ) : (
                                                <span className="text-muted">—</span>
                                            )}
                                        </td>
                                        <td className={numericCellClass}>
                                            {isTtftValid ? (
                                                <Tooltip
                                                    content={t('usage.session.models.ttftTooltip', {
                                                        p50: formatTtft(row.p50TtftMs),
                                                        avg: formatTtft(row.avgTtftMs),
                                                        samples: formatCount(
                                                            row.ttftSamples,
                                                            t.locale,
                                                        ),
                                                    })}
                                                >
                                                    <span className="cursor-default">
                                                        {ttftLabel}
                                                    </span>
                                                </Tooltip>
                                            ) : (
                                                <span className="text-muted">—</span>
                                            )}
                                        </td>
                                        <td className={numericCellClass}>
                                            {row.isPriced ? (
                                                formatUsd(row.costUsd)
                                            ) : (
                                                <span className="text-muted">
                                                    {t('usage.cost.noPrice')}
                                                </span>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </HorizontalScrollArea>
            )}
        </ReportCard>
    );
}
