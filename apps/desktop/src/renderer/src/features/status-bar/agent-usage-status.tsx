import type { AgentUsageReadout } from '@caxri/protocol';
import {
    agentProviderCatalog,
    agentUsageCostLabel,
    currentResetCredits,
    defaultAgentUsageGuardSettings,
    defaultAppSettings,
    formatTokens,
    isPlanPaceDismissed,
    isResetCreditRedeemable,
} from '@caxri/protocol';
import { ChartColumn } from 'lucide-react';

import { usePolledQuery } from '@/hooks/use-polled-query';
import { useRelativeTime } from '@/hooks/use-relative-time';

import { StructuredTooltip } from '../../components/structured-tooltip';
import type { Translate } from '../../i18n';
import { useTranslation } from '../../i18n';
import { cn } from '../../lib/utilities';
import { useSettings } from '../../stores/selectors';
import { ResetCreditAction } from '../usage/reset-credit/reset-credit-action';
import { useUsageFilterStore } from '../usage/usage-filter-store';
import { UsageGuardQuickControl } from '../usage/usage-guard/usage-guard-quick-control';
import { openUsagePageForTerminal } from '../usage/usage-page-request';
import { AgentDailyCostBars } from './agent-daily-cost-bars';
import {
    activeWeeklyLimitWindow,
    agentUsageLabel,
    agentUsageLimitRows,
    agentUsageLimitTone,
    agentUsagePaceNote,
    agentUsageResetCreditsNote,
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
    const resetCreditsLabel = t('statusBar.usage.resetCredits');
    const usageRows = agentUsageLimitRows(
        readout.limit,
        now,
        limitObservedAgo,
        t,
        providerUsageGuard,
    ).map((row) =>
        spendableCredits && row.label === resetCreditsLabel
            ? {
                  ...row,
                  value: (
                      <>
                          {row.value}
                          <ResetCreditAction
                              credits={spendableCredits}
                              disabledReason={t('statusBar.usage.useResetCreditBlockedNote')}
                              isEnabled={isResetCreditUsable}
                              terminalId={terminalId}
                          />
                      </>
                  ),
              }
            : row,
    );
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
        ...usageRows,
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
    const notes = [
        ...(resetCreditsNote ? [resetCreditsNote] : []),
        ...(spendableCredits && !isResetCreditUsable
            ? [t('statusBar.usage.useResetCreditBlockedNote')]
            : []),
        ...(paceNote ? [paceNote] : []),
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
