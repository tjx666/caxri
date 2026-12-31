import type { AgentUsageReadout } from '@caxri/protocol';
import {
    agentProviderCatalog,
    agentUsageCostLabel,
    currentResetCredits,
    defaultAgentUsageGuardSettings,
    defaultAppSettings,
    formatPlanName,
    formatTokens,
    isPlanPaceDismissed,
    isResetCreditRedeemable,
} from '@caxri/protocol';
import { ChartColumn } from 'lucide-react';

import { usePolledQuery } from '@/hooks/use-polled-query';
import { useRelativeTime } from '@/hooks/use-relative-time';

import type { StructuredTooltipNote } from '../../components/structured-tooltip';
import { StructuredTooltip } from '../../components/structured-tooltip';
import { Progress } from '../../components/ui/progress';
import type { Translate } from '../../i18n';
import { useTranslation } from '../../i18n';
import { cn } from '../../lib/utilities';
import { useSettings } from '../../stores/selectors';
import { ResetCreditAction } from '../usage/reset-credit/reset-credit-action';
import { useUsageFilterStore } from '../usage/usage-filter-store';
import { UsageGuardQuickControl } from '../usage/usage-guard/usage-guard-quick-control';
import { openUsagePageForTerminal } from '../usage/usage-page-request';
import { AgentDailyCostBars } from './agent-daily-cost-bars';
import type { AgentUsageLimitDisplayRow } from './agent-usage/limit-display';
import {
    agentUsageLimitDisplayRows,
    agentUsageResetCreditsNote,
    agentUsageResetCreditsValue,
} from './agent-usage/limit-display';
import {
    activeWeeklyLimitWindow,
    agentUsageLabel,
    agentUsageLimitTone,
    agentUsagePaceNote,
    agentUsageWarningReason,
    dailyWeeklyLimitRowLabel,
} from './agent-usage-label';
import { useAgentUsageClock } from './hooks/use-agent-usage-clock';
import { StatusItem } from './status-item';

/**
 * `121k: 120k input, 900 output, 80k cache read`. Cache kinds the provider never reported are left out rather than
 * listed as zero.
 */
function describeTokens(tokens: AgentUsageReadout['tokens'], t: Translate): string {
    const parts = [
        t('statusBar.usage.tokensInput', { count: formatTokens(tokens.input) }),
        t('statusBar.usage.tokensOutput', { count: formatTokens(tokens.output) }),
    ];
    if (tokens.cacheRead > 0)
        parts.push(t('statusBar.usage.tokensCacheRead', { count: formatTokens(tokens.cacheRead) }));
    if (tokens.cacheWrite > 0)
        parts.push(
            t('statusBar.usage.tokensCacheWrite', { count: formatTokens(tokens.cacheWrite) }),
        );
    return t('statusBar.usage.tokensSummary', {
        total: formatTokens(tokens.total),
        parts: parts.join(t('statusBar.usage.listSeparator')),
    });
}

function LimitDisplayRowValue({ row }: { row: AgentUsageLimitDisplayRow }) {
    return (
        <span className="flex min-w-0 flex-col gap-1">
            {row.windows.map((window) => (
                <span key={window.key} className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex flex-wrap items-baseline gap-x-1.5">
                        {row.isGrouped && <span className="text-muted">{window.windowName}</span>}
                        <span>{window.value}</span>
                    </span>
                    {window.evenPacePercent !== undefined && (
                        <Progress
                            aria-hidden
                            className="my-0.5"
                            pace={{ evenPercent: window.evenPacePercent }}
                            size="compact"
                            value={window.remainingPercent}
                            variant={window.isWarning ? 'meterWarning' : 'meter'}
                        />
                    )}
                </span>
            ))}
        </span>
    );
}

function buildAgentUsageRows({
    cost,
    hasPlanLimits,
    isResetCreditUsable,
    limitObservedAgo,
    now,
    providerUsageGuard,
    readout,
    spendableCredits,
    t,
    terminalId,
    usageScope,
    weeklyWindow,
}: {
    cost: string | undefined;
    hasPlanLimits: boolean;
    isResetCreditUsable: boolean;
    limitObservedAgo: string | undefined;
    now: number;
    providerUsageGuard: ReturnType<typeof defaultAgentUsageGuardSettings>;
    readout: AgentUsageReadout;
    spendableCredits: ReturnType<typeof currentResetCredits>;
    t: Translate;
    terminalId: string;
    usageScope: ReturnType<typeof useUsageFilterStore.getState>['scope'];
    weeklyWindow: ReturnType<typeof activeWeeklyLimitWindow>;
}) {
    const limit = readout.limit;
    const plan = limit && formatPlanName(limit.provider, limit.planType, limit.rateLimitTier);
    const limitDisplayRows = agentUsageLimitDisplayRows(limit, now, t, providerUsageGuard);
    const resetCreditsValue = agentUsageResetCreditsValue(limit, now, t);
    return [
        { label: t('statusBar.usage.tokens'), value: describeTokens(readout.tokens, t) },
        {
            label: t('statusBar.usage.estimatedCost'),
            value: cost ?? t('statusBar.usage.noPrice'),
        },
        ...(cost && readout.unpricedModels.length > 0
            ? [
                  {
                      label: t('statusBar.usage.noPrice'),
                      value: readout.unpricedModels.join(', '),
                  },
              ]
            : []),
        {
            label: dailyWeeklyLimitRowLabel(weeklyWindow, usageScope, t),
            value: (
                <AgentDailyCostBars
                    now={now}
                    provider={readout.provider}
                    weeklyWindow={weeklyWindow}
                />
            ),
        },
        {
            label: t('statusBar.usage.models'),
            value: readout.models.join(', '),
            isCode: true,
        },
        ...(plan ? [{ label: t('statusBar.usage.plan'), value: plan }] : []),
        ...limitDisplayRows.map((row) => ({
            label: row.label,
            value: <LimitDisplayRowValue row={row} />,
        })),
        ...(resetCreditsValue
            ? [
                  {
                      label: t('statusBar.usage.resetCredits'),
                      value: spendableCredits ? (
                          <>
                              {resetCreditsValue}
                              <ResetCreditAction
                                  credits={spendableCredits}
                                  disabledReason={t('statusBar.usage.useResetCreditBlockedNote')}
                                  isEnabled={isResetCreditUsable}
                                  terminalId={terminalId}
                              />
                          </>
                      ) : (
                          resetCreditsValue
                      ),
                  },
              ]
            : []),
        ...(limitObservedAgo && limitDisplayRows.length > 0
            ? [{ label: t('statusBar.usage.limitsAsOf'), value: limitObservedAgo }]
            : []),
        ...(hasPlanLimits
            ? [
                  {
                      label: t('statusBar.usage.maxLimits'),
                      isControl: true,
                      value: (
                          <UsageGuardQuickControl
                              provider={readout.provider}
                              value={providerUsageGuard}
                          />
                      ),
                  },
              ]
            : []),
    ];
}

/**
 * Running tokens and estimated cost of the conversation in the active Agent Terminal, plus the newest account-wide
 * rate-limit window. Clicking opens the Usage page narrowed to this Terminal's Session, the closest unit the report
 * attributes usage to; a Terminal outside any Session opens the whole report. Renders nothing for a Shell or before the
 * conversation records any usage, so it never holds a slot to say "none".
 */
export function AgentUsageStatus({ terminalId }: { terminalId: string }) {
    const { t } = useTranslation();
    // Reads only `data`: the query tracks which fields render, and `dataUpdatedAt` advances on every 2-second poll.
    const { data: readout } = usePolledQuery(
        'terminal.agentUsage',
        { terminalId },
        { label: 'terminal.agentUsage', intervalMs: 2_000, staleTime: 1_000, retry: false },
    );
    const limitObservedAgo = useRelativeTime(readout?.limit?.observedAt);
    const now = useAgentUsageClock(readout?.limit);
    const settings = useSettings();
    const usageScope = useUsageFilterStore((state) => state.scope);
    if (!readout) return null;
    const providerUsageGuard =
        settings?.['agents.providers'][readout.provider].usageGuard ??
        defaultAgentUsageGuardSettings(readout.provider);
    const hasPlanLimits = agentProviderCatalog[readout.provider].capabilities.planLimits;
    const chipOptions = {
        limitWindows:
            settings?.['statusBar.usage.limitWindows'] ??
            defaultAppSettings['statusBar.usage.limitWindows'],
        usageGuard: providerUsageGuard,
    };
    const label = agentUsageLabel(readout, now, chipOptions, t);
    const agentName = agentProviderCatalog[readout.provider].displayName;
    const cost = agentUsageCostLabel(readout);
    const isPaceDismissed = isPlanPaceDismissed(readout.limit, now);
    const limitTone = agentUsageLimitTone(readout, now, chipOptions, isPaceDismissed);
    const warningReason = agentUsageWarningReason(readout, now, chipOptions, t, isPaceDismissed);
    const weeklyWindow = activeWeeklyLimitWindow(readout.limit, readout.models, now);
    const ariaLabel = warningReason
        ? t('statusBar.usage.ariaLabelWarning', { agent: agentName, label, reason: warningReason })
        : t('statusBar.usage.ariaLabel', { agent: agentName, label });
    // The pace note explains why the chip warns; once the user dismisses that warning the tooltip stops repeating it.
    const paceNote = isPaceDismissed ? undefined : agentUsagePaceNote(readout, now, t);
    const resetCreditsNote = agentUsageResetCreditsNote(readout.limit, now, t);
    // Only Codex banks resets, and only its running Chat can spend one, so the action is Codex's alone.
    const spendableCredits =
        readout.provider === 'codex' ? currentResetCredits(readout.limit, now) : undefined;
    const isResetCreditUsable = isResetCreditRedeemable(readout.limit, now);
    const rows = buildAgentUsageRows({
        cost,
        hasPlanLimits,
        isResetCreditUsable,
        limitObservedAgo,
        now,
        providerUsageGuard,
        readout,
        spendableCredits,
        t,
        terminalId,
        usageScope,
        weeklyWindow,
    });
    const notes: StructuredTooltipNote[] = [
        ...(resetCreditsNote ? [resetCreditsNote] : []),
        ...(spendableCredits && !isResetCreditUsable
            ? [t('statusBar.usage.useResetCreditBlockedNote')]
            : []),
        ...(paceNote ? [{ text: paceNote, tone: 'warning' as const }] : []),
    ];
    return (
        <StatusItem
            ariaLabel={ariaLabel}
            className={cn('statusbar-agent-usage', limitTone === 'warning' && 'text-warning')}
            icon={<ChartColumn />}
            interactiveTitle={spendableCredits !== undefined || hasPlanLimits}
            isUrgent={limitTone === 'warning'}
            onClick={() => openUsagePageForTerminal(terminalId)}
            title={
                <StructuredTooltip
                    eyebrow={t('statusBar.usage.eyebrow', { agent: agentName })}
                    title={label}
                    rows={rows}
                    notes={notes}
                    hint={t('statusBar.usage.clickToOpen')}
                />
            }
        >
            {label}
        </StatusItem>
    );
}
