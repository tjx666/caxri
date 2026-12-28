import type { SessionUsageReport } from '@caxri/protocol';
import { formatTokens, formatUsd } from '@caxri/protocol';
import { Archive, ChevronRight } from 'lucide-react';

import { ReportCard } from '../../../components/report-card';
import {
    cellClass,
    numericCellClass,
    numericHeadClass,
    tableHeadClass,
} from '../../../components/report-table-classes';
import { HorizontalScrollArea } from '../../../components/scroll-fade';
import { Button } from '../../../components/ui/button';
import { useTranslation } from '../../../i18n';
import { AgentIdentityIcon } from '../../../icons/agents/agent-identity-icon';
import { localizedDuration } from '../../../lib/usage-format';
import { cn } from '../../../lib/utilities';
import { sessionTitleForDisplay } from '../../session/session-title';
import { countLabel } from '../usage-metrics';
import { openSessionUsagePage } from '../usage-page-request';

/**
 * Delegated child Sessions created by this Session, each clickable to open its own dedicated Session Usage page.
 */
export function DelegatedCard({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const { delegated } = report;
    if (delegated.children.length === 0) return null;

    return (
        <ReportCard
            title={t('usage.session.delegated.title')}
            caption={t('usage.session.delegated.caption', {
                sessions: countLabel(t, delegated.totalSessions, 'session'),
                cost: formatUsd(delegated.costUsd),
            })}
        >
            <HorizontalScrollArea>
                <table className="w-full min-w-[34rem] table-fixed border-collapse">
                    <thead>
                        <tr>
                            <th className={tableHeadClass}>{t('usage.sessions.session')}</th>
                            <th className={cn(numericHeadClass, 'w-20')}>{t('usage.tokens')}</th>
                            <th className={cn(numericHeadClass, 'w-24')}>
                                {t('usage.agentTime.title')}
                            </th>
                            <th className={cn(numericHeadClass, 'w-20')}>
                                {t('usage.cost.title')}
                            </th>
                            <th className="w-8" />
                        </tr>
                    </thead>
                    <tbody>
                        {delegated.children.map((child) => {
                            const title = child.isDeleted
                                ? t('usage.sessions.deletedTitle')
                                : sessionTitleForDisplay(child.title, t);
                            return (
                                <tr key={child.sessionId}>
                                    <td className={cellClass}>
                                        <span className="flex min-w-0 items-center gap-2">
                                            <span className="flex flex-none items-center gap-1">
                                                {child.providers.map((provider) => (
                                                    <AgentIdentityIcon
                                                        key={provider}
                                                        identity={provider}
                                                        size={12}
                                                    />
                                                ))}
                                            </span>
                                            <Button
                                                type="button"
                                                size="inline"
                                                variant="link"
                                                aria-label={t('usage.sessions.filterLabel', {
                                                    title,
                                                })}
                                                className={cn(
                                                    'min-w-0 justify-start truncate text-left text-[12px] font-normal',
                                                    child.isDeleted || child.isArchived
                                                        ? 'text-muted'
                                                        : 'text-foreground',
                                                )}
                                                onClick={() => {
                                                    openSessionUsagePage(child.sessionId);
                                                }}
                                            >
                                                {title}
                                            </Button>
                                            {child.isActive && (
                                                <span className="inline-flex flex-none items-center rounded-sm border border-border bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-success">
                                                    {t('usage.session.delegated.active')}
                                                </span>
                                            )}
                                            {child.isArchived && (
                                                <Archive
                                                    aria-label={t('usage.sessions.archived')}
                                                    className="flex-none text-muted"
                                                    size={12}
                                                />
                                            )}
                                            {child.isDeleted && (
                                                <span className="inline-flex flex-none items-center rounded-sm border border-border bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-muted">
                                                    {t('usage.rowStatus.deleted')}
                                                </span>
                                            )}
                                        </span>
                                    </td>
                                    <td className={numericCellClass}>
                                        {formatTokens(child.tokens)}
                                    </td>
                                    <td className={numericCellClass}>
                                        {localizedDuration(child.activeMs, t)}
                                    </td>
                                    <td className={numericCellClass}>
                                        {child.hasUnpriced && child.costUsd <= 0 ? (
                                            <span className="text-muted">
                                                {t('usage.cost.noPrice')}
                                            </span>
                                        ) : (
                                            formatUsd(child.costUsd)
                                        )}
                                    </td>
                                    <td className={cn(cellClass, 'text-right text-muted')}>
                                        <Button
                                            type="button"
                                            size="icon"
                                            variant="ghost"
                                            aria-label={t('usage.sessions.filterLabel', { title })}
                                            className="ml-auto size-5 rounded-md text-muted hover:text-foreground"
                                            onClick={() => {
                                                openSessionUsagePage(child.sessionId);
                                            }}
                                        >
                                            <ChevronRight aria-hidden="true" size={14} />
                                        </Button>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </HorizontalScrollArea>
        </ReportCard>
    );
}
