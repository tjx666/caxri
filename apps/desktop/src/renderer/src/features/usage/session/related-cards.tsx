import type { SessionUsageReport } from '@caxri/protocol';
import { formatLineCount, formatTokens, formatUsd } from '@caxri/protocol';
import { GitMerge, GitPullRequest, GitPullRequestClosed } from 'lucide-react';

import { ReportCard } from '../../../components/report-card';
import { FOCUS_RING_CLASS_NAME } from '../../../components/ui/button';
import { Tooltip } from '../../../components/ui/tooltip';
import { useTranslation } from '../../../i18n';
import { AgentIdentityIcon } from '../../../icons/agents/agent-identity-icon';
import { openExternalUrl } from '../../../lib/external-link';
import { formatCount } from '../../../lib/locale-format';
import { localizedDuration } from '../../../lib/usage-format';
import { cn } from '../../../lib/utilities';
import { pushToast } from '../../../stores/toasts';
import { sessionTitleForDisplay } from '../../session/session-title';

function shortConversationId(id: string): string {
    return id.length <= 16 ? id : `${id.slice(0, 8)}…${id.slice(-6)}`;
}

function openPullRequest(url: string): void {
    void openExternalUrl(url, (message) => pushToast('error', message));
}

function SessionPullRequestsCard({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    if (report.pullRequests.length === 0) return null;

    return (
        <ReportCard
            title={t('usage.session.pullRequests.title')}
            caption={t('usage.session.pullRequests.caption', {
                merged: formatCount(report.totals.pullRequestsMerged, t.locale),
                created: formatCount(report.totals.pullRequestsCreated, t.locale),
            })}
        >
            <ul className="m-0 grid list-none gap-1 p-0">
                {report.pullRequests.map((row) => (
                    <li key={row.url}>
                        <button
                            className={cn(
                                'grid w-full cursor-pointer grid-cols-[auto_1fr_auto] items-center gap-2 rounded-sm border border-transparent px-1.5 py-1 text-left text-[12px] hover:bg-list-hover-background hover:text-list-hover-foreground',
                                FOCUS_RING_CLASS_NAME,
                            )}
                            type="button"
                            onClick={() => {
                                openPullRequest(row.url);
                            }}
                        >
                            {row.state === 'merged' ? (
                                <GitMerge aria-hidden="true" className="text-merged" size={12} />
                            ) : row.state === 'open' ? (
                                <GitPullRequest
                                    aria-hidden="true"
                                    className="text-success"
                                    size={12}
                                />
                            ) : (
                                <GitPullRequestClosed
                                    aria-hidden="true"
                                    className="text-muted"
                                    size={12}
                                />
                            )}
                            <span className="truncate">
                                {row.title || `${row.repository}#${row.number}`}
                                <span className="text-muted">
                                    {' '}
                                    {row.repository}#{row.number}
                                </span>
                            </span>
                            <span className="flex items-center gap-2 text-[11px] tabular-nums">
                                <span className="text-muted">
                                    {t(`usage.session.pullRequests.state.${row.state}`)}
                                </span>
                                {(row.additions > 0 || row.deletions > 0) && (
                                    <span>
                                        <span className="text-diff-stat-added">
                                            +{formatLineCount(row.additions)}
                                        </span>{' '}
                                        <span className="text-diff-stat-removed">
                                            -{formatLineCount(row.deletions)}
                                        </span>
                                    </span>
                                )}
                            </span>
                        </button>
                    </li>
                ))}
            </ul>
        </ReportCard>
    );
}

function SessionConversationsCard({ report }: { report: SessionUsageReport }) {
    const { t } = useTranslation();
    if (report.conversations.length === 0) return null;

    return (
        <ReportCard
            title={t('usage.session.conversations.title')}
            caption={formatCount(report.conversations.length, t.locale)}
        >
            <div className="grid gap-1.5">
                {report.conversations.map((conversation) => (
                    <div
                        key={`${conversation.provider}:${conversation.agentSessionId}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border px-2.5 py-1.5 text-[11px]"
                    >
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <AgentIdentityIcon identity={conversation.provider} size={12} />
                            <Tooltip content={conversation.agentSessionId}>
                                <span className="font-mono text-foreground">
                                    {shortConversationId(conversation.agentSessionId)}
                                </span>
                            </Tooltip>
                            {conversation.isResumedFromOtherSession && (
                                <span className="inline-flex items-center rounded-sm border border-border bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-muted">
                                    {conversation.ownerSessionTitle
                                        ? t('usage.session.conversations.resumedFromNamed', {
                                              title: sessionTitleForDisplay(
                                                  conversation.ownerSessionTitle,
                                                  t,
                                              ),
                                          })
                                        : t('usage.session.conversations.resumedFrom')}
                                </span>
                            )}
                            {conversation.isUnavailable && (
                                <span className="inline-flex items-center rounded-sm bg-warning-badge px-1.5 py-0.5 text-[10px] font-medium text-warning-badge-foreground">
                                    {t('usage.session.conversations.unavailable')}
                                </span>
                            )}
                        </div>
                        <div className="flex flex-none items-center gap-3 text-muted tabular-nums">
                            <span>{formatTokens(conversation.tokens)}</span>
                            <span>{localizedDuration(conversation.activeMs, t)}</span>
                            {conversation.hasUnpriced && conversation.costUsd <= 0 ? (
                                <span className="text-muted">{t('usage.cost.noPrice')}</span>
                            ) : (
                                <span className="font-medium text-foreground">
                                    {formatUsd(conversation.costUsd)}
                                </span>
                            )}
                        </div>
                    </div>
                ))}
            </div>
        </ReportCard>
    );
}

/**
 * Pull requests and underlying Agent conversations associated with this Session.
 */
export function RelatedCards({ report }: { report: SessionUsageReport }) {
    const hasPullRequests = report.pullRequests.length > 0;
    const hasConversations = report.conversations.length > 0;
    if (!hasPullRequests && !hasConversations) return null;

    return (
        <div
            className={
                hasPullRequests && hasConversations ? 'grid gap-3 @3xl:grid-cols-2' : 'grid gap-3'
            }
        >
            <SessionPullRequestsCard report={report} />
            <SessionConversationsCard report={report} />
        </div>
    );
}
