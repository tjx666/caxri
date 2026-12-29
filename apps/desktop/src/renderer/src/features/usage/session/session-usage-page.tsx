import type { SessionUsageReport } from '@caxri/protocol';
import { ArrowUpRight, BarChart3, ChartColumn, RefreshCw } from 'lucide-react';

import { LoadingSkeleton } from '../../../components/loading-skeleton';
import { Button } from '../../../components/ui/button';
import { Empty, EmptyMedia, EmptyTitle } from '../../../components/ui/empty';
import { Spinner } from '../../../components/ui/spinner';
import { useTranslation } from '../../../i18n';
import { AgentIdentityIcon } from '../../../icons/agents/agent-identity-icon';
import { useSessionById } from '../../../stores/selectors';
import { sessionTitleForDisplay } from '../../session/session-title';
import { usageLoadFailureText } from '../usage-metrics';
import { openUsagePage, openUsageSession } from '../usage-page-request';
import { CacheCard } from './cache-card';
import { DelegatedCard } from './delegated-card';
import { didSessionUsageRefreshFail, sessionCoverageNotes, sessionUsageBodyState } from './format';
import { LoopsCard } from './loops-card';
import { ModelsCard } from './models-card';
import { OverviewSection } from './overview-section';
import { QuotaCard } from './quota-card';
import { RelatedCards } from './related-cards';
import { ToolsCard } from './tools-card';
import { useSessionUsageReport } from './use-session-usage-report';

function SessionCoverageNote({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const notes = sessionCoverageNotes(t, report);
    return (
        <div className="grid gap-1 text-[11px] leading-[1.5] text-muted">
            {notes.map((note) => (
                <p key={note} className="m-0">
                    {note}
                </p>
            ))}
        </div>
    );
}

function SessionUsageBody({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const state = sessionUsageBodyState(report);

    if (state === 'scanning') {
        return <LoadingSkeleton variant="page" label={t('usage.session.scanning')} />;
    }

    if (state === 'empty') {
        return (
            <div className="@container mx-auto grid max-w-6xl gap-3 p-4">
                <Empty className="py-12">
                    <EmptyMedia>
                        <ChartColumn aria-hidden="true" size={24} />
                    </EmptyMedia>
                    <EmptyTitle>{t('usage.session.empty.title')}</EmptyTitle>
                    <p className="m-0 max-w-[420px] text-[12px] text-muted">
                        {t('usage.session.empty.description')}
                    </p>
                </Empty>
                <QuotaCard report={report} />
                <SessionCoverageNote report={report} />
            </div>
        );
    }

    return (
        <div className="@container mx-auto grid max-w-6xl gap-3 p-4">
            <OverviewSection report={report} />
            <QuotaCard report={report} />
            <ModelsCard report={report} />
            <CacheCard report={report} />
            <LoopsCard report={report} />
            <ToolsCard report={report} />
            <DelegatedCard report={report} />
            <RelatedCards report={report} />
            <SessionCoverageNote report={report} />
        </div>
    );
}

function SessionUsageHeader({
    canOpenLiveSession,
    forceRefresh,
    hasRefreshError,
    isBusy,
    report,
    sessionId,
    title,
}: {
    canOpenLiveSession: boolean;
    forceRefresh: () => void;
    hasRefreshError: boolean;
    isBusy: boolean;
    report: SessionUsageReport | undefined;
    sessionId: string;
    title: string;
}) {
    const { t } = useTranslation();
    return (
        <div className="flex flex-wrap items-end justify-between gap-3 bg-surface pt-4 pr-4 pb-3 pl-4">
            <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                    {report && report.session.providers.length > 0 && (
                        <span className="flex flex-none items-center gap-1">
                            {report.session.providers.map((provider) => (
                                <AgentIdentityIcon key={provider} identity={provider} size={14} />
                            ))}
                        </span>
                    )}
                    <h1 className="m-0 truncate text-[15px] font-semibold">{title}</h1>
                    {report?.session.isArchived && (
                        <span className="inline-flex items-center rounded-sm border border-border bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-muted">
                            {t('usage.sessions.archived')}
                        </span>
                    )}
                    {report?.session.isDeleted && (
                        <span className="inline-flex items-center rounded-sm border border-border bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-muted">
                            {t('usage.rowStatus.deleted')}
                        </span>
                    )}
                </div>
                <p className="mt-1 mb-0 flex flex-wrap items-center gap-1.5 text-[11px] leading-[1.45] text-muted">
                    <span>{t('usage.session.subtitle')}</span>
                    {report?.session.projectTitle && (
                        <>
                            <span aria-hidden="true">·</span>
                            <span>{report.session.projectTitle}</span>
                            {report.session.isProjectRemoved && (
                                <span className="inline-flex items-center rounded-sm border border-border bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-muted">
                                    {t('usage.rowStatus.removed')}
                                </span>
                            )}
                        </>
                    )}
                    {report?.coverage.isScanPending && (
                        <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1">
                                {t('usage.session.scanning')}
                                <Spinner aria-hidden="true" className="size-3" />
                            </span>
                        </>
                    )}
                    {hasRefreshError && (
                        <>
                            <span aria-hidden="true">·</span>
                            <span className="text-danger">{t('usage.refreshFailed')}</span>
                            <Button
                                size="inline"
                                variant="link"
                                className="text-[11px] text-foreground underline-offset-2"
                                onClick={forceRefresh}
                            >
                                {t('common.retry')}
                            </Button>
                        </>
                    )}
                </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" disabled={isBusy} onClick={forceRefresh}>
                    {isBusy ? (
                        <Spinner aria-hidden="true" className="size-3" />
                    ) : (
                        <RefreshCw aria-hidden="true" size={12} />
                    )}
                    {t('usage.session.refresh')}
                </Button>
                {canOpenLiveSession && (
                    <Button size="sm" variant="ghost" onClick={() => openUsageSession(sessionId)}>
                        <ArrowUpRight aria-hidden="true" size={12} />
                        {t('usage.session.openSession')}
                    </Button>
                )}
                <Button size="sm" variant="ghost" onClick={openUsagePage}>
                    <BarChart3 aria-hidden="true" size={12} />
                    {t('usage.session.openAllUsage')}
                </Button>
            </div>
        </div>
    );
}

/**
 * Dedicated single-Session Usage analysis page (`caxri-session-usage://<sessionId>`). Focuses on one Session's cost
 * breakdown, per-model TPS/TTFT, cache-break locator, context distribution, loops, tools/skills, output bytes, plan
 * quotas, and related PRs/delegated Sessions, without global aggregate filters.
 */
export function SessionUsagePage({ sessionId }: { sessionId: string }) {
    const { t } = useTranslation();
    const liveSession = useSessionById(sessionId);
    const {
        query,
        forceRefresh,
        isForceRefreshing,
        isRefreshError,
        refreshError,
        refreshSubmittedAt,
    } = useSessionUsageReport(sessionId);
    const report = query.data;

    const rawTitle = liveSession?.title ?? report?.session.title;
    const title = report?.session.isDeleted
        ? t('usage.sessions.deletedTitle')
        : rawTitle
          ? sessionTitleForDisplay(rawTitle, t)
          : t('editor.tab.sessionUsage');
    const canOpenLiveSession = Boolean(liveSession && !liveSession.archivedAt);
    const hasRefreshError = didSessionUsageRefreshFail(query, {
        isError: isRefreshError,
        submittedAt: refreshSubmittedAt,
    });
    const retryInitialLoad = () => {
        void query.refetch();
    };

    return (
        <div
            data-session-usage-page
            className="grid h-full grid-rows-[auto_minmax(0,1fr)] overflow-hidden p-px"
        >
            <SessionUsageHeader
                canOpenLiveSession={canOpenLiveSession}
                forceRefresh={forceRefresh}
                hasRefreshError={hasRefreshError}
                isBusy={isForceRefreshing}
                report={report}
                sessionId={sessionId}
                title={title}
            />
            <div className="min-h-0 overflow-y-auto" aria-busy={query.isFetching}>
                {report ? (
                    <SessionUsageBody report={report} />
                ) : query.isError ? (
                    <Empty className="h-full">
                        <EmptyTitle className="text-danger">{t('usage.loadFailed')}</EmptyTitle>
                        <p className="m-0 max-w-[420px] text-[12px] text-muted">
                            {usageLoadFailureText(t, refreshError ?? query.error)}
                        </p>
                        <Button size="sm" variant="secondary" onClick={retryInitialLoad}>
                            <RefreshCw aria-hidden="true" size={12} />
                            {t('common.retry')}
                        </Button>
                    </Empty>
                ) : (
                    <LoadingSkeleton variant="page" label={t('usage.session.loading')} />
                )}
            </div>
        </div>
    );
}
