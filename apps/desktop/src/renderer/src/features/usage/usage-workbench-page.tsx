import type { AgentProvider, UsageRange, UsageReport, UsageScope } from '@caxri/protocol';
import { agentProviderCatalog, agentProviderIds } from '@caxri/protocol';
import { ChartColumn, RefreshCw } from 'lucide-react';

import { LoadingSkeleton } from '../../components/loading-skeleton';
import { Button } from '../../components/ui/button';
import { Empty, EmptyMedia, EmptyTitle } from '../../components/ui/empty';
import { Spinner } from '../../components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '../../components/ui/toggle-group';
import { Tooltip } from '../../components/ui/tooltip';
import type { Translate, TranslationKey } from '../../i18n';
import { useTranslation } from '../../i18n';
import { AgentIdentityIcon } from '../../icons/agents/agent-identity-icon';
import { cn } from '../../lib/utilities';
import type { UsageCustomRange } from './usage-custom-range';
import { LOCAL_TIME_ZONE } from './usage-custom-range';
import type { UsageAgentFilter } from './usage-filter-store';
import { ALL_AGENTS, rememberUsageFilters, useUsageFilterStore } from './usage-filter-store';
import {
    didUsageRefreshFail,
    formatDate,
    usageEmptyState,
    usageLoadFailureText,
    usageRangeLabel,
    usageScanCaption,
} from './usage-metrics';
import { UsageRangePicker } from './usage-range-picker';
import { UsageSections } from './usage-sections';
import { useUsageReport } from './use-usage-report';

const SCOPES: ReadonlyArray<{
    value: UsageScope;
    labelKey: TranslationKey;
    descriptionKey: TranslationKey;
}> = [
    {
        value: 'caxri',
        labelKey: 'usage.scope.caxri',
        descriptionKey: 'usage.scope.caxriDescription',
    },
    {
        value: 'all',
        labelKey: 'usage.scope.thisMac',
        descriptionKey: 'usage.scope.thisMacDescription',
    },
];

/**
 * The date range plus the price basis: every dollar figure below is an API list-price estimate, not what a subscription
 * plan bills, and the page header is the one line every card sits under.
 */
function rangeCaption(t: Translate, report: UsageReport): string {
    const end = report.rangeEnd ?? report.today;
    const range = !report.rangeStart
        ? t('usage.caption.allTime', { end: formatDate(t, end) })
        : report.rangeStart === end
          ? formatDate(t, end)
          : t('usage.caption.range', {
                end: formatDate(t, end),
                start: formatDate(t, report.rangeStart),
            });
    const scan = usageScanCaption(t, report);
    return `${range} · ${t('usage.caption.priceBasis')}${scan ? ` · ${scan}` : ''}`;
}

function UsageBody({
    hideLimits = false,
    report,
    agent,
    onShowAllAgents,
    onShowThisMac,
}: {
    hideLimits?: boolean;
    report: UsageReport;
    agent: AgentProvider | undefined;
    onShowAllAgents: () => void;
    /**
     * Present only in the Caxri scope: an empty Caxri report often sits beside Agent work run in a plain terminal, and
     * the scope switch that reveals it is easy to miss in the header.
     */
    onShowThisMac?: () => void;
}) {
    const { t } = useTranslation();
    const empty = usageEmptyState(t, report, agent);
    if (empty?.kind === 'scanning')
        return <LoadingSkeleton variant="page" label={t('usage.empty.scanning')} />;
    if (empty?.kind === 'agentFilter')
        return (
            <Empty className="h-full">
                <EmptyMedia>
                    <ChartColumn aria-hidden="true" size={24} />
                </EmptyMedia>
                <EmptyTitle>{empty.title}</EmptyTitle>
                <Button size="sm" variant="secondary" onClick={onShowAllAgents}>
                    {t('usage.empty.showAllAgents')}
                </Button>
            </Empty>
        );
    if (empty?.kind === 'noUsage')
        return (
            <Empty className="h-full">
                <EmptyMedia>
                    <ChartColumn aria-hidden="true" size={24} />
                </EmptyMedia>
                <EmptyTitle>{t('usage.empty.noUsage')}</EmptyTitle>
                <p className="m-0 max-w-[420px] text-[12px] text-muted">
                    {t('usage.empty.noUsageDescription')}
                </p>
                {onShowThisMac && (
                    <Button size="sm" variant="secondary" onClick={onShowThisMac}>
                        {t('usage.empty.showThisMac')}
                    </Button>
                )}
            </Empty>
        );
    return <UsageSections hideLimits={hideLimits} report={report} />;
}

/**
 * The report request for the page's current selection; an Agent filter is sent only when one is set.
 */
function usageReportParameters({
    agent,
    custom,
    range,
    scope,
}: {
    agent: UsageAgentFilter;
    custom: UsageCustomRange | undefined;
    range: UsageRange;
    scope: UsageScope;
}) {
    return {
        timeZone: LOCAL_TIME_ZONE,
        range,
        ...(range === 'custom' && custom && { start: custom.start, end: custom.end }),
        scope,
        ...(agent !== ALL_AGENTS && { provider: agent }),
    };
}

function UsagePageHeader({
    agent,
    custom,
    embedded,
    isShowingPreviousSelection,
    onAgentChange,
    onRangeChange,
    onRetry,
    onScopeChange,
    range,
    refreshFailed,
    report,
    scope,
}: {
    agent: UsageAgentFilter;
    custom: UsageCustomRange | undefined;
    embedded: boolean;
    isShowingPreviousSelection: boolean;
    onAgentChange: (next: UsageAgentFilter) => void;
    onRangeChange: (next: UsageRange, nextCustom?: UsageCustomRange) => void;
    onRetry: () => void;
    onScopeChange: (next: UsageScope) => void;
    range: UsageRange;
    refreshFailed: boolean;
    report: UsageReport | undefined;
    scope: UsageScope;
}) {
    const { t } = useTranslation();

    return (
        <div
            className={cn(
                'flex flex-wrap justify-between gap-3 bg-surface',
                embedded
                    ? 'items-center border-b border-border px-4 py-2.5'
                    : 'items-end pt-4 pr-4 pb-3 pl-4',
            )}
        >
            <div className="min-w-0">
                {!embedded && <h1 className="m-0 text-[15px] font-semibold">{t('usage.title')}</h1>}
                <p
                    className={cn(
                        'mb-0 text-[11px] leading-[1.45] text-muted',
                        embedded ? 'mt-0' : 'mt-1',
                    )}
                >
                    {isShowingPreviousSelection ? (
                        <span className="inline-flex items-center gap-1.5">
                            {t('usage.caption.updating', {
                                range: usageRangeLabel(t, range, custom),
                            })}
                            <Spinner aria-hidden="true" className="size-3" />
                        </span>
                    ) : report ? (
                        rangeCaption(t, report)
                    ) : (
                        t('usage.caption.default')
                    )}
                    {refreshFailed && (
                        <>
                            {' · '}
                            <span className="text-danger">{t('usage.refreshFailed')}</span>
                            {' · '}
                            <Button
                                size="inline"
                                variant="link"
                                className="text-[11px] text-foreground underline-offset-2"
                                onClick={onRetry}
                            >
                                {t('common.retry')}
                            </Button>
                        </>
                    )}
                </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
                <ToggleGroup
                    aria-label={t('usage.scope.label')}
                    value={[scope]}
                    onValueChange={(next: UsageScope[]) => {
                        if (next[0]) onScopeChange(next[0]);
                    }}
                >
                    {SCOPES.map((item) => (
                        <Tooltip key={item.value} content={t(item.descriptionKey)}>
                            <ToggleGroupItem value={item.value}>{t(item.labelKey)}</ToggleGroupItem>
                        </Tooltip>
                    ))}
                </ToggleGroup>
                <ToggleGroup
                    aria-label={t('usage.filter.agent')}
                    value={[agent]}
                    onValueChange={(next: UsageAgentFilter[]) => {
                        if (next[0]) onAgentChange(next[0]);
                    }}
                >
                    <ToggleGroupItem value={ALL_AGENTS}>
                        {t('usage.filter.allAgents')}
                    </ToggleGroupItem>
                    {agentProviderIds.map((provider) => (
                        <Tooltip
                            key={provider}
                            content={agentProviderCatalog[provider].displayName}
                        >
                            <ToggleGroupItem
                                aria-label={agentProviderCatalog[provider].displayName}
                                value={provider}
                            >
                                <AgentIdentityIcon identity={provider} size={14} />
                            </ToggleGroupItem>
                        </Tooltip>
                    ))}
                </ToggleGroup>
                <UsageRangePicker custom={custom} range={range} onChange={onRangeChange} />
            </div>
        </div>
    );
}

/**
 * Usage Workbench tab: token usage, estimated API cost, Agent time, and delivery outcomes for Agent Sessions started in
 * Caxri Sessions, or for every Agent Session on this Mac. A failed first read names a closed reason
 * (`usageLoadFailureReason`), never the Server's raw message. Everything is computed by the Server from local
 * transcripts; see `docs/usage.md`.
 */
export function UsageWorkbenchPage({ embedded = false }: { embedded?: boolean } = {}) {
    const { t } = useTranslation();
    const scope = useUsageFilterStore((state) => state.scope);
    const agent = useUsageFilterStore((state) => state.agent);
    const range = useUsageFilterStore((state) => state.range);
    const custom = useUsageFilterStore((state) => state.custom);
    const setScope = (next: UsageScope) => rememberUsageFilters({ scope: next });
    const setAgent = (next: UsageAgentFilter) => rememberUsageFilters({ agent: next });
    const setRange = (next: UsageRange, nextCustom?: UsageCustomRange) =>
        rememberUsageFilters(nextCustom ? { range: next, custom: nextCustom } : { range: next });
    const query = useUsageReport(usageReportParameters({ agent, custom, range, scope }));
    const report = query.data;
    /**
     * `keepPreviousData` keeps the last report on screen while a newly picked range, scope, or Agent loads, so the
     * caption names the selection right away and the body dims until its own figures arrive.
     */
    const isShowingPreviousSelection = query.isPlaceholderData;
    const retry = () => {
        void query.refetch();
    };

    return (
        // `p-px` keeps the header's fill off the pane's 1px inset focus ring, which it otherwise painted over.
        <div
            data-usage-page
            className={cn(
                'grid h-full grid-rows-[auto_minmax(0,1fr)] overflow-hidden',
                !embedded && 'p-px',
            )}
        >
            <UsagePageHeader
                agent={agent}
                custom={custom}
                embedded={embedded}
                isShowingPreviousSelection={isShowingPreviousSelection}
                range={range}
                refreshFailed={didUsageRefreshFail(query)}
                report={report}
                scope={scope}
                onAgentChange={setAgent}
                onRangeChange={setRange}
                onRetry={retry}
                onScopeChange={setScope}
            />
            <div
                className={cn(
                    'min-h-0 overflow-y-auto transition-opacity',
                    isShowingPreviousSelection && 'opacity-50',
                )}
                aria-busy={query.isFetching}
            >
                {report ? (
                    <UsageBody
                        agent={agent === ALL_AGENTS ? undefined : agent}
                        hideLimits={embedded}
                        report={report}
                        onShowAllAgents={() => setAgent(ALL_AGENTS)}
                        onShowThisMac={scope === 'caxri' ? () => setScope('all') : undefined}
                    />
                ) : query.isError ? (
                    <Empty className="h-full">
                        <EmptyTitle className="text-danger">{t('usage.loadFailed')}</EmptyTitle>
                        <p className="m-0 max-w-[420px] text-[12px] text-muted">
                            {usageLoadFailureText(t, query.error)}
                        </p>
                        <Button size="sm" variant="secondary" onClick={retry}>
                            <RefreshCw aria-hidden="true" size={12} />
                            {t('common.retry')}
                        </Button>
                    </Empty>
                ) : (
                    <LoadingSkeleton variant="page" label={t('usage.loading')} />
                )}
            </div>
        </div>
    );
}
