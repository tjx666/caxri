import type { AgentUsageGuardSettings, SessionUsageReport, UsageLimit } from '@caxri/protocol';
import {
    agentProviderCatalog,
    currentResetCredits,
    defaultAgentUsageGuardSettings,
    formatPlanName,
    formatWeeklyDailyTargetPercent,
    formatWeeklyLimitPercent,
    isResetCreditRedeemable,
    isWeeklyLimitWindow,
    orderLimitWindowsForDisplay,
    weeklyLimitDailyTargetPercent,
} from '@caxri/protocol';

import { ReportCard } from '../../../components/report-card';
import { Progress } from '../../../components/ui/progress';
import { useRelativeTime } from '../../../hooks/use-relative-time';
import { useTranslation } from '../../../i18n';
import { formatCount } from '../../../lib/locale-format';
import { limitWindowKey } from '../../../lib/usage-format';
import { cn } from '../../../lib/utilities';
import { useSessionAgentTerminalId, useSettings } from '../../../stores/selectors';
import { agentUsageResetCreditsValue } from '../../status-bar/agent-usage/limit-display';
import {
    dailyWeeklyLimitSeries,
    formatWeeklyTodayPercent,
} from '../../status-bar/agent-usage-label';
import { StatusBars } from '../../status-bar/status-bars';
import { ProviderLabel } from '../provider-label';
import { ResetCreditAction } from '../reset-credit/reset-credit-action';
import { UsageGuardQuickControl } from '../usage-guard/usage-guard-quick-control';
import { describeLimitWindowDisplay } from '../usage-presentation';

const DAY_BAR_WIDTH = 10;

function QuotaWindowRow({
    generatedAt,
    observedAgo,
    provider,
    today,
    usageGuard,
    weeklyLimitActivity,
    window,
}: {
    generatedAt: number;
    observedAgo: string | undefined;
    provider: UsageLimit['provider'];
    today: string;
    usageGuard: AgentUsageGuardSettings;
    weeklyLimitActivity: SessionUsageReport['weeklyLimitActivity'];
    window: UsageLimit['windows'][number];
}) {
    const { t } = useTranslation();
    const display = describeLimitWindowDisplay({ generatedAt, provider, t, usageGuard, window });
    const showWeeklyChart = !display.isReset && isWeeklyLimitWindow(window);

    let weeklyChart = null;
    if (showWeeklyChart) {
        const days = dailyWeeklyLimitSeries({
            weeklyLimitActivity,
            provider,
            window,
            today,
            now: generatedAt,
        });
        const dailyTarget = weeklyLimitDailyTargetPercent(window.windowMinutes);
        const dailyTargetLabel = formatWeeklyDailyTargetPercent(dailyTarget);
        const todayUsed = days.at(-1)?.usedPercent ?? 0;
        const todayLabel = formatWeeklyTodayPercent(todayUsed, dailyTarget);
        weeklyChart = (
            <div className="pt-1 text-[11px]">
                <StatusBars
                    barWidth={DAY_BAR_WIDTH}
                    bars={days.map((day, index) => {
                        const isToday = index === days.length - 1;
                        const usedLabel = isToday
                            ? todayLabel
                            : formatWeeklyLimitPercent(day.usedPercent);
                        return {
                            key: day.date,
                            label: isToday
                                ? t('statusBar.usage.dailyWeeklyLimitTodayBarLabel', {
                                      used: usedLabel,
                                  })
                                : t('statusBar.usage.dailyWeeklyLimitBarLabel', {
                                      date: day.date,
                                      used: usedLabel,
                                  }),
                            tone: isToday && day.usedPercent > dailyTarget ? 'warning' : undefined,
                            value: day.usedPercent,
                        };
                    })}
                    caption={() => {
                        const base = t('statusBar.usage.dailyWeeklyLimitCaption', {
                            today: todayLabel,
                            daily: dailyTargetLabel,
                        });
                        return todayUsed > 100
                            ? t('statusBar.usage.dailyWeeklyLimitCaptionWithNotes', {
                                  caption: base,
                                  notes: t('statusBar.usage.dailyWeeklyLimitIncludesReset'),
                              })
                            : base;
                    }}
                    captionPlacement="below"
                    referenceLine={{
                        label: t('statusBar.usage.dailyWeeklyLimitReference', {
                            daily: dailyTargetLabel,
                        }),
                        value: dailyTarget,
                    }}
                />
            </div>
        );
    }

    return (
        <div className="grid gap-1">
            <div className="flex flex-wrap justify-between gap-2 text-[11px]">
                <span className="text-muted">{display.name}</span>
                {display.isReset ? (
                    <span className="text-muted">
                        {observedAgo
                            ? t('usage.limits.resetSince', { time: observedAgo })
                            : t('usage.limits.resetSinceUnknown')}
                    </span>
                ) : (
                    <span className="tabular-nums">
                        {t('usage.limits.left', { percent: display.remaining })}
                        {display.resetLabel && (
                            <span className="text-muted"> · {display.resetLabel}</span>
                        )}
                        {display.customThreshold !== undefined && (
                            <span className="text-muted">
                                {' '}
                                · {t('usage.limits.max', { percent: display.customThreshold })}
                            </span>
                        )}
                    </span>
                )}
            </div>
            <Progress
                aria-label={t(
                    display.isReset ? 'usage.limits.resetLabel' : 'usage.limits.leftLabel',
                    { name: display.name },
                )}
                className={cn(display.isReset && 'opacity-40')}
                marker={display.marker}
                pace={display.evenPace}
                value={display.remaining}
                variant={display.barVariant}
            />
            {display.paceSummary && (
                <p className="m-0 text-[11px] text-warning tabular-nums" data-usage-pace-summary="">
                    {display.paceSummary}
                </p>
            )}
            {weeklyChart}
        </div>
    );
}

function ProviderQuotaFooter({
    codexTerminalId,
    credits,
    isRedeemable,
    limit,
    resetCreditValue,
}: {
    codexTerminalId: string | undefined;
    credits: ReturnType<typeof currentResetCredits>;
    isRedeemable: boolean;
    limit: UsageLimit;
    resetCreditValue: string | undefined;
}) {
    const { t } = useTranslation();
    if (!(resetCreditValue ?? limit.credits)) return null;
    return (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-[11px] text-muted">
            {resetCreditValue ? (
                <span className="flex flex-wrap items-center gap-1 tabular-nums">
                    <span>{t('statusBar.usage.resetCredits')}:</span>
                    <span className="text-foreground">{resetCreditValue}</span>
                    {limit.provider === 'codex' && credits && codexTerminalId && (
                        <ResetCreditAction
                            credits={credits}
                            disabledReason={t('statusBar.usage.useResetCreditBlockedNote')}
                            isEnabled={isRedeemable}
                            terminalId={codexTerminalId}
                        />
                    )}
                </span>
            ) : (
                <span />
            )}
            {limit.credits && (
                <span className="tabular-nums">
                    {limit.credits.unlimited
                        ? t('usage.session.quota.unlimitedCredits')
                        : limit.credits.balance !== undefined
                          ? t('usage.session.quota.creditBalance', {
                                balance: limit.credits.currency
                                    ? `${limit.credits.currency} ${limit.credits.balance.toFixed(2)}`
                                    : formatCount(limit.credits.balance, t.locale),
                            })
                          : null}
                </span>
            )}
        </div>
    );
}

function ProviderQuotaBlock({
    codexTerminalId,
    generatedAt,
    limit,
    today,
    weeklyLimitActivity,
}: {
    codexTerminalId: string | undefined;
    generatedAt: number;
    limit: UsageLimit;
    today: string;
    weeklyLimitActivity: SessionUsageReport['weeklyLimitActivity'];
}) {
    const { t } = useTranslation();
    const observedAgo = useRelativeTime(limit.observedAt);
    const settings = useSettings();
    const plan = formatPlanName(limit.provider, limit.planType, limit.rateLimitTier);
    const credits = currentResetCredits(limit, generatedAt);
    const isRedeemable = isResetCreditRedeemable(limit, generatedAt);
    const resetCreditValue = agentUsageResetCreditsValue(limit, generatedAt, t);
    const usageGuard =
        settings?.['agents.providers'][limit.provider].usageGuard ??
        defaultAgentUsageGuardSettings(limit.provider);
    const hasPlanLimits = agentProviderCatalog[limit.provider].capabilities.planLimits;

    return (
        <div className="grid gap-2.5 rounded-sm border border-border bg-elevated/25 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <ProviderLabel provider={limit.provider} />
                <span className="text-[11px] text-muted">
                    {plan}
                    {plan && observedAgo && ' · '}
                    {observedAgo && t('usage.limits.asOf', { time: observedAgo })}
                </span>
            </div>
            <div className="grid gap-2.5">
                {orderLimitWindowsForDisplay(limit.windows).map((window) => (
                    <QuotaWindowRow
                        key={limitWindowKey(window)}
                        generatedAt={generatedAt}
                        observedAgo={observedAgo}
                        provider={limit.provider}
                        today={today}
                        usageGuard={usageGuard}
                        weeklyLimitActivity={weeklyLimitActivity}
                        window={window}
                    />
                ))}
            </div>
            {hasPlanLimits && (
                <div className="border-t border-border pt-2">
                    <UsageGuardQuickControl
                        showLabel
                        provider={limit.provider}
                        value={usageGuard}
                    />
                </div>
            )}
            <ProviderQuotaFooter
                codexTerminalId={codexTerminalId}
                credits={credits}
                isRedeemable={isRedeemable}
                limit={limit}
                resetCreditValue={resetCreditValue}
            />
        </div>
    );
}

/**
 * Account-wide plan quota windows, trailing 7-day weekly quota bars with daily target reference line, and banked reset
 * credits for every provider associated with this Session.
 */
export function QuotaCard({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    const codexTerminalId = useSessionAgentTerminalId(report.session.id, 'codex');
    if (report.limits.length === 0) return null;

    return (
        <ReportCard title={t('usage.limits.title')} caption={t('usage.session.quota.caption')}>
            <div className={cn('grid gap-3', report.limits.length > 1 && '@3xl:grid-cols-2')}>
                {report.limits.map((limit) => (
                    <ProviderQuotaBlock
                        key={limit.provider}
                        codexTerminalId={codexTerminalId}
                        generatedAt={report.generatedAt}
                        limit={limit}
                        today={report.today}
                        weeklyLimitActivity={report.weeklyLimitActivity}
                    />
                ))}
            </div>
        </ReportCard>
    );
}
