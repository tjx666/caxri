import { useMemo, useState } from 'react';

import type { AgentProvider, UsageLimit } from '@caxri/protocol';
import { agentProviderCatalog } from '@caxri/protocol';
import { Terminal } from 'lucide-react';

import { ReportCard } from '../../components/report-card';
import { Button } from '../../components/ui/button';
import { Empty, EmptyMedia, EmptyTitle } from '../../components/ui/empty';
import { useTranslation } from '../../i18n';
import { AgentIdentityIcon } from '../../icons/agents/agent-identity-icon';
import { cn } from '../../lib/utilities';
import { useCaxriQuery } from '../../queries/client';
import { useDialogStore } from '../../stores/dialogs';
import { ClaudeWindowsForm } from '../settings/claude-windows/claude-windows-form';
import { useAgentAvailability } from '../terminal/hooks/use-agent-availability';
import { agentReadinessHint } from '../terminal/new-terminal-agent';
import { ProviderCard } from './provider-card';
import { partitionAccountProviders, shouldShowClaudeWindowsSection } from './status';

const ACCOUNTS_LIMITS_STALE_MS = 15_000;

function UninstalledProvidersCard({ providers }: { providers: readonly AgentProvider[] }) {
    const { t } = useTranslation();
    if (providers.length === 0) return null;
    return (
        <ReportCard
            caption={t('accounts.notInstalled.caption')}
            title={t('accounts.notInstalled.title')}
        >
            <div className="divide-y divide-border" data-accounts-not-installed="">
                {providers.map((provider) => {
                    const name = agentProviderCatalog[provider].displayName;
                    const hint = agentReadinessHint(provider, 'notInstalled', t);
                    return (
                        <div
                            key={provider}
                            className="flex flex-wrap items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                        >
                            <div className="flex min-w-0 items-center gap-2.5">
                                <span className="flex-none opacity-50 grayscale">
                                    <AgentIdentityIcon identity={provider} size={15} />
                                </span>
                                <div className="min-w-0">
                                    <div className="text-[12px] font-medium text-foreground">
                                        {name}
                                    </div>
                                    {hint && (
                                        <p className="m-0 truncate text-[11px] text-muted">
                                            {hint}
                                        </p>
                                    )}
                                </div>
                            </div>
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                    useDialogStore
                                        .getState()
                                        .openSettings('agent-executable', provider)
                                }
                            >
                                {t('accounts.notInstalled.configure')}
                            </Button>
                        </div>
                    );
                })}
            </div>
        </ReportCard>
    );
}

/**
 * Aggregated single-account overview: Tier-1 installed/signed-out provider cards with observed limits and inline Usage
 * Guard controls, the full-width Claude 5-hour window keeper below when Claude is signed in, and a compact Tier-2 "Not
 * installed" list at the bottom so unused CLIs stay out of the way.
 */
export function AccountsOverview() {
    const { t } = useTranslation();
    const readiness = useAgentAvailability(true);
    const limitsQuery = useCaxriQuery(
        'usage.limits',
        {},
        { retry: false, staleTime: ACCOUNTS_LIMITS_STALE_MS },
    );
    const [mountedAt] = useState(Date.now);
    const limitsByProvider = useMemo(() => {
        const map = new Map<AgentProvider, UsageLimit>();
        const limits = limitsQuery.data ?? [];
        for (const limit of limits) map.set(limit.provider, limit);
        return map;
    }, [limitsQuery.data]);
    const generatedAt = Math.max(mountedAt, limitsQuery.dataUpdatedAt);
    const { active, uninstalled } = partitionAccountProviders(readiness, limitsByProvider);
    const showClaudeWindows = shouldShowClaudeWindowsSection(readiness);

    return (
        <div className="min-h-0 flex-1 overflow-y-auto" data-accounts-overview="">
            <div className="@container mx-auto grid max-w-5xl gap-4 p-4">
                {active.length > 0 ? (
                    <div
                        className={cn(
                            'grid grid-cols-1 gap-3',
                            active.length > 1 && '@3xl:grid-cols-2',
                        )}
                    >
                        {active.map((provider) => (
                            <ProviderCard
                                key={provider}
                                generatedAt={generatedAt}
                                issue={readiness.get(provider)}
                                limit={limitsByProvider.get(provider)}
                                provider={provider}
                            />
                        ))}
                    </div>
                ) : (
                    <Empty className="py-8">
                        <EmptyMedia>
                            <Terminal aria-hidden="true" size={24} />
                        </EmptyMedia>
                        <EmptyTitle>{t('accounts.empty.title')}</EmptyTitle>
                        <p className="m-0 max-w-[420px] text-[12px] text-muted">
                            {t('accounts.empty.description')}
                        </p>
                    </Empty>
                )}

                {showClaudeWindows && (
                    <ReportCard
                        caption={t('settings.row.claudeWindows.description')}
                        title={t('accounts.claudeWindows.title')}
                    >
                        <ClaudeWindowsForm />
                    </ReportCard>
                )}

                <UninstalledProvidersCard providers={uninstalled} />

                <p className="m-0 text-[11px] text-muted">{t('accounts.multiAccountNote')}</p>
            </div>
        </div>
    );
}
