import type {
    AgentChatCommandDelegation,
    AgentChatWorkItem,
    AgentDelegationStatusEntry,
    DelegationType,
} from '@caxri/protocol';
import { agentProviderCatalog, isDelegationRetryPending } from '@caxri/protocol';
import type { LucideIcon } from 'lucide-react';
import {
    AtSign,
    Forward,
    MessagesSquare,
    MousePointerClick,
    RotateCcw,
    ScanSearch,
} from 'lucide-react';

import { Tooltip } from '@/components/ui/tooltip';
import { useClockTick } from '@/hooks/use-clock-tick';

import { useTranslation } from '../../../i18n';
import { cn } from '../../../lib/utilities';
import { useProjectById, useSessionById } from '../../../stores/selectors';
import {
    delegationCopy,
    delegationCopyInput,
    isDelegationCopyClockDependent,
} from '../../delegation/delegation-copy';
import { useDelegationStatuses } from '../../delegation/hooks/use-delegation-statuses';
import { useSessionPullRequest } from '../../primary-sidebar/hooks/use-session-pull-request';
import { sessionPullRequestPresentation } from '../../primary-sidebar/session-pull-request';
import { SessionPullRequestIndicator } from '../../primary-sidebar/session-pull-request-indicator';
import { sessionTitleForDisplay } from '../../session/session-title';
import { AgentChatDelegationGlyph } from './agent-chat-delegation-glyph';
import { delegationRecordsOf, delegationRecordSummary } from './agent-chat-delegation-records';
import { useCanOpenDelegatedChild } from './hooks/use-can-open-delegated-child';
import { useIsDelegationLive } from './hooks/use-is-delegation-live';
import { openDelegatedChild } from './side-view/delegated-child-opener';

const NO_IDS: readonly string[] = [];

/**
 * A typed task's record says what was asked, so a second opinion, a review, computer use, and an X search read apart at
 * a glance.
 */
const TYPE_ICONS: Record<DelegationType | 'none', LucideIcon> = {
    'none': Forward,
    'second-opinion': MessagesSquare,
    'review': ScanSearch,
    'computer-use': MousePointerClick,
    'x-search': AtSign,
};

/**
 * The record's text: what was asked of which Agent for a typed task, else the plain "Delegated to" line.
 */
function recordLabel(
    status: AgentDelegationStatusEntry | undefined,
    title: string,
    t: ReturnType<typeof useTranslation>['t'],
): string {
    return status?.type
        ? t(`delegation.record.type.${status.type}`, {
              agent: agentProviderCatalog[status.provider].displayName,
              title,
          })
        : t('delegation.record.label', { title });
}

function recordDisplayText(
    status: AgentDelegationStatusEntry | undefined,
    title: string | undefined,
    isArchived: boolean,
    projectTitle: string | undefined,
    t: ReturnType<typeof useTranslation>['t'],
): string {
    if (title === undefined) return t('delegation.record.unavailable');
    const displayTitle = isArchived ? t('agentChat.delegated.archived', { title }) : title;
    const label = recordLabel(status, displayTitle, t);
    return projectTitle ? `${label} · ${projectTitle}` : label;
}

/**
 * The accessible name of a record that opens its child: restoring an archived child, or the task's state (and that it
 * was retried) with the title, or the title alone when the Server no longer has the task's state.
 */
function recordOpenAria(
    state: { headline: string; isRetried: boolean } | undefined,
    title: string,
    isArchived: boolean,
    t: ReturnType<typeof useTranslation>['t'],
): string {
    if (isArchived) return t('agentChat.delegated.restoreAndOpen', { title });
    if (!state) return t('delegation.record.openAriaUnknown', { title });
    const status = state.isRetried
        ? `${state.headline}, ${t('delegation.retry.retried')}`
        : state.headline;
    return t('delegation.record.openAria', { status, title });
}

const ROW_CLASS_NAME =
    'flex w-full min-w-0 flex-col gap-0.5 rounded px-1 py-0.5 text-[12px] leading-5 text-muted';

/**
 * One delegation in the timeline: "Delegated to <child title> · <child Project>" (for a typed task, what was asked of
 * which Agent: "Asked Codex for a review: <title>"), with the state of that task (not of the Session's newest one) as
 * the glyph. The row opens the child. A child the Workbench no longer lists reads as unavailable and does not open, and
 * a failed one that never launched a Terminal does not open either.
 */
function DelegationRecordRow({
    delegation,
    isLive,
    status,
}: {
    delegation: AgentChatCommandDelegation;
    isLive: boolean;
    status: AgentDelegationStatusEntry | undefined;
}) {
    const { t } = useTranslation();
    const copyInput = status ? delegationCopyInput(status) : {};
    // Only a reset or retry time ages; every other record reads no clock.
    const now = useClockTick('minute', isLive && isDelegationCopyClockDependent(copyInput));
    const session = useSessionById(delegation.sessionId);
    const project = useProjectById(session?.projectId);
    const { pullRequest } = useSessionPullRequest(delegation.sessionId, { isEnabled: isLive });
    const isOpenable = useCanOpenDelegatedChild(delegation.sessionId, status?.status === 'failed');
    const copy = delegationCopy(copyInput, now, t);
    // A task whose state the Server no longer has shows no state rather than the "No task details" headline.
    const glyph = status ? copy.glyph : 'ordinary';
    const isArchived = session?.archivedAt !== undefined;
    const title = session ? sessionTitleForDisplay(session.title, t) : undefined;
    // A pending scheduled retry holds `retriedAs` too, but nothing was retried yet: its clock glyph says so instead.
    const isRetried = status?.retriedAs !== undefined && !isDelegationRetryPending(status);
    const summary = delegationRecordSummary(status, delegation.delegationId);
    const prTooltip = pullRequest
        ? `${sessionPullRequestPresentation(pullRequest, t).ariaLabel} · ${pullRequest.title}`
        : undefined;
    const Icon = TYPE_ICONS[status?.type ?? 'none'];
    const content = (
        <>
            <span className="flex w-full min-w-0 items-center gap-2">
                <span className="flex h-5 w-4 shrink-0 items-center justify-center">
                    <Icon aria-hidden="true" className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1 truncate">
                    {recordDisplayText(status, title, isArchived, project?.title, t)}
                </span>
                {pullRequest && (
                    <Tooltip content={prTooltip}>
                        <span
                            className="inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums opacity-85"
                            data-delegation-record-pr={pullRequest.number}
                        >
                            <SessionPullRequestIndicator pullRequest={pullRequest} />
                            <span>#{pullRequest.number}</span>
                        </span>
                    </Tooltip>
                )}
                {isRetried && (
                    <Tooltip content={t('delegation.retry.retried')}>
                        <span className="flex shrink-0 items-center">
                            <RotateCcw aria-hidden="true" className="size-3" />
                        </span>
                    </Tooltip>
                )}
                <AgentChatDelegationGlyph glyph={glyph} label={copy.headline} />
            </span>
            {summary && (
                <span
                    className="line-clamp-2 pl-6 text-[11px] leading-4 text-muted/85"
                    data-delegation-record-summary={delegation.delegationId}
                >
                    {summary}
                </span>
            )}
        </>
    );
    if (!isOpenable || title === undefined)
        return (
            <div
                className={ROW_CLASS_NAME}
                data-agent-chat-delegation-record={delegation.delegationId}
            >
                {content}
            </div>
        );
    const ariaLabel = recordOpenAria(
        status && { headline: copy.headline, isRetried },
        title,
        isArchived,
        t,
    );
    return (
        <Tooltip content={ariaLabel} disabled={!isArchived}>
            <button
                aria-label={ariaLabel}
                className={cn(
                    ROW_CLASS_NAME,
                    'cursor-pointer border-0 bg-transparent text-left hover:bg-list-hover-background hover:text-list-hover-foreground focus-visible:outline focus-visible:outline-accent',
                )}
                data-agent-chat-delegation-record={delegation.delegationId}
                type="button"
                onClick={() => openDelegatedChild(delegation.sessionId)}
            >
                {content}
            </button>
        </Tooltip>
    );
}

/**
 * The record rows of one command that delegated work, in place of its ordinary command row. The tasks' states are read
 * together, once for the command, by task ID; the rows hold IDs only and the titles, Projects, and states are joined
 * here at render time, so no answer text or summary ever reaches the transcript.
 *
 * A Chat kept alive behind another Session reads no states and ticks no clock (`DelegationLiveContext`): it asks for no
 * task IDs, so the pushes that refresh them re-render nothing here, and showing the Session reads the cached states
 * again.
 */
export function AgentChatDelegationRecordRows({ item }: { item: AgentChatWorkItem }) {
    const delegations = delegationRecordsOf(item);
    const isLive = useIsDelegationLive();
    const statuses = useDelegationStatuses(
        isLive ? delegations.map((delegation) => delegation.delegationId) : NO_IDS,
    );
    return (
        <div className="flex flex-col">
            {delegations.map((delegation) => (
                <DelegationRecordRow
                    delegation={delegation}
                    isLive={isLive}
                    key={delegation.delegationId}
                    status={statuses.get(delegation.delegationId)}
                />
            ))}
        </div>
    );
}
