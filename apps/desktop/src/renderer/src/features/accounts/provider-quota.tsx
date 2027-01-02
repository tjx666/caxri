import type { AgentUsageGuardSettings, UsageLimit } from '@caxri/protocol';
import { orderLimitWindowsForDisplay } from '@caxri/protocol';

import { Progress } from '../../components/ui/progress';
import { Tooltip } from '../../components/ui/tooltip';
import { useTranslation } from '../../i18n';
import { formatCount } from '../../lib/locale-format';
import { limitWindowKey } from '../../lib/usage-format';
import { cn } from '../../lib/utilities';
import { agentUsageResetCreditsValue } from '../status-bar/agent-usage/limit-display';
import { describeLimitWindowDisplay } from '../usage/usage-presentation';

/**
 * Renders the ordered quota windows and optional pace warnings for one provider inside the Accounts overview.
 */
export function ProviderQuota({
    generatedAt,
    limit,
    observedAgo,
    usageGuard,
}: {
    generatedAt: number;
    limit: UsageLimit;
    observedAgo: string | undefined;
    usageGuard: AgentUsageGuardSettings;
}) {
    const { t } = useTranslation();
    const ordered = orderLimitWindowsForDisplay(limit.windows);
    return (
        <div className="grid gap-2.5">
            {ordered.map((window) => {
                const display = describeLimitWindowDisplay({
                    generatedAt,
                    provider: limit.provider,
                    t,
                    usageGuard,
                    window,
                });
                return (
                    <div key={limitWindowKey(window)} className="grid gap-1">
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
                                            ·{' '}
                                            {t('usage.limits.max', {
                                                percent: display.customThreshold,
                                            })}
                                        </span>
                                    )}
                                </span>
                            )}
                        </div>
                        <Progress
                            aria-label={t(
                                display.isReset
                                    ? 'usage.limits.resetLabel'
                                    : 'usage.limits.leftLabel',
                                { name: display.name },
                            )}
                            className={cn(display.isReset && 'opacity-40')}
                            marker={display.marker}
                            pace={display.evenPace}
                            value={display.remaining}
                            variant={display.barVariant}
                        />
                        {display.paceSummary && (
                            <p
                                className="m-0 text-[11px] text-warning tabular-nums"
                                data-usage-pace-summary=""
                            >
                                {display.paceSummary}
                            </p>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

/**
 * Optional footer strip showing read-only Codex reset credits and observed credit balances on a provider card.
 */
export function ProviderCardFooter({
    generatedAt,
    limit,
}: {
    generatedAt: number;
    limit: UsageLimit;
}) {
    const { t } = useTranslation();
    const resetCreditValue = agentUsageResetCreditsValue(limit, generatedAt, t);
    if (!(resetCreditValue ?? limit.credits)) return null;
    const creditBalanceLabel = !limit.credits
        ? null
        : limit.credits.unlimited
          ? t('usage.session.quota.unlimitedCredits')
          : limit.credits.balance === undefined
            ? null
            : t('usage.session.quota.creditBalance', {
                  balance: limit.credits.currency
                      ? `${limit.credits.currency} ${limit.credits.balance.toFixed(2)}`
                      : formatCount(limit.credits.balance, t.locale),
              });
    return (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-[11px] text-muted">
            {resetCreditValue ? (
                <Tooltip content={t('accounts.quota.resetCreditReadOnlyNote')}>
                    <span className="inline-flex items-center gap-1 tabular-nums">
                        <span>{t('statusBar.usage.resetCredits')}:</span>
                        <span className="text-foreground">{resetCreditValue}</span>
                    </span>
                </Tooltip>
            ) : (
                <span />
            )}
            {creditBalanceLabel && <span className="tabular-nums">{creditBalanceLabel}</span>}
        </div>
    );
}
