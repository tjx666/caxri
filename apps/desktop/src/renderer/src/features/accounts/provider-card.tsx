import type { AgentProvider, AgentUsageGuardSettings, UsageLimit } from '@caxri/protocol';
import {
    agentProviderCatalog,
    defaultAgentUsageGuardSettings,
    formatPlanName,
} from '@caxri/protocol';
import { Copy, Terminal } from 'lucide-react';

import { Button } from '../../components/ui/button';
import { useRelativeTime } from '../../hooks/use-relative-time';
import { useTranslation } from '../../i18n';
import { useSelectedSessionId, useSettings } from '../../stores/selectors';
import type { AgentReadinessIssue } from '../terminal/new-terminal-agent';
import { agentReadinessHint, agentSignInCommand } from '../terminal/new-terminal-agent';
import { ProviderLabel } from '../usage/provider-label';
import { UsageGuardQuickControl } from '../usage/usage-guard/usage-guard-quick-control';
import { signInProviderFromAccounts } from './accounts-client';
import { ProviderCardFooter, ProviderQuota } from './provider-quota';

function ProviderSignInBody({
    issue,
    provider,
}: {
    issue: AgentReadinessIssue;
    provider: AgentProvider;
}) {
    const { t } = useTranslation();
    const selectedSessionId = useSelectedSessionId();
    const signInCommand = agentSignInCommand(provider, issue);
    const readinessHint = agentReadinessHint(provider, issue, t);

    return (
        <div className="flex flex-col gap-2.5">
            {readinessHint && (
                <p className="m-0 text-[12px] leading-[1.45] text-muted">{readinessHint}</p>
            )}
            {signInCommand && (
                <div className="flex flex-wrap items-center gap-2">
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                            void signInProviderFromAccounts(signInCommand, selectedSessionId);
                        }}
                    >
                        {selectedSessionId ? (
                            <Terminal aria-hidden="true" size={12} />
                        ) : (
                            <Copy aria-hidden="true" size={12} />
                        )}
                        {t(
                            selectedSessionId
                                ? 'accounts.signIn.inTerminal'
                                : 'accounts.signIn.copyCommand',
                        )}
                    </Button>
                    {!selectedSessionId && (
                        <code className="rounded-sm bg-elevated px-1.5 py-0.5 font-mono text-[11px] text-muted">
                            {signInCommand}
                        </code>
                    )}
                </div>
            )}
        </div>
    );
}

function ProviderQuotaBody({
    generatedAt,
    limit,
    observedAgo,
    provider,
    usageGuard,
}: {
    generatedAt: number;
    limit: UsageLimit | undefined;
    observedAgo: string | undefined;
    provider: AgentProvider;
    usageGuard: AgentUsageGuardSettings;
}) {
    const { t } = useTranslation();
    const descriptor = agentProviderCatalog[provider];
    const hasPlanLimits = descriptor.capabilities.planLimits;

    if (limit && limit.windows.length > 0) {
        return (
            <>
                <ProviderQuota
                    generatedAt={generatedAt}
                    limit={limit}
                    observedAgo={observedAgo}
                    usageGuard={usageGuard}
                />
                {hasPlanLimits && (
                    <div className="border-t border-border pt-2">
                        <UsageGuardQuickControl showLabel provider={provider} value={usageGuard} />
                    </div>
                )}
                <ProviderCardFooter generatedAt={generatedAt} limit={limit} />
            </>
        );
    }

    return (
        <>
            <p className="m-0 text-[12px] leading-[1.45] text-muted">
                {hasPlanLimits
                    ? t('accounts.quota.noneObserved')
                    : t('accounts.quota.notReported', {
                          provider: descriptor.displayName,
                      })}
            </p>
            {hasPlanLimits && (
                <div className="mt-auto border-t border-border pt-2">
                    <UsageGuardQuickControl showLabel provider={provider} value={usageGuard} />
                </div>
            )}
        </>
    );
}

/**
 * Tier-1 card for an installed, signed-out, or quota-reporting Agent provider in the Accounts & Usage overview. Renders
 * observed plan limits, inline Usage Guard caps, credit summaries, or a direct sign-in action when signed out.
 */
export function ProviderCard({
    generatedAt,
    issue,
    limit,
    provider,
}: {
    generatedAt: number;
    issue: AgentReadinessIssue | undefined;
    limit: UsageLimit | undefined;
    provider: AgentProvider;
}) {
    const { t } = useTranslation();
    const settings = useSettings();
    const observedAgo = useRelativeTime(limit?.observedAt);
    const plan = limit ? formatPlanName(provider, limit.planType, limit.rateLimitTier) : undefined;
    const usageGuard =
        settings?.['agents.providers'][provider].usageGuard ??
        defaultAgentUsageGuardSettings(provider);
    const statusText = `${plan ?? t('accounts.status.installed')}${observedAgo ? ` · ${t('usage.limits.asOf', { time: observedAgo })}` : ''}`;

    return (
        <section
            className="flex flex-col gap-3 rounded-md border border-border bg-surface p-3.5"
            data-accounts-provider-card={provider}
        >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <ProviderLabel provider={provider} />
                {issue === 'signInRequired' ? (
                    <span className="text-[11px] font-medium text-warning">
                        {t('accounts.status.signedOut')}
                    </span>
                ) : (
                    <span className="text-[11px] text-muted">{statusText}</span>
                )}
            </div>

            {issue === 'signInRequired' ? (
                <ProviderSignInBody issue={issue} provider={provider} />
            ) : (
                <ProviderQuotaBody
                    generatedAt={generatedAt}
                    limit={limit}
                    observedAgo={observedAgo}
                    provider={provider}
                    usageGuard={usageGuard}
                />
            )}
        </section>
    );
}
