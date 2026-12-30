import { useState } from 'react';

import { Forward } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';

import { useTranslation } from '../../../../i18n';
import { useProjectById, useSessionById, useTerminal } from '../../../../stores/selectors';
import { detachDelegatedSession } from '../../../delegation/control/delegation-control-commands';
import { DelegationPresetChip } from '../../../delegation/delegation-preset-chip';
import { DelegationQuestionCard } from '../../../delegation/delegation-question-card';
import { DelegationRetryControls } from '../../../delegation/delegation-retry-controls';
import { sessionTitleForDisplay } from '../../../session/session-title';
import type { DelegationOrigin } from '../agent-chat-delegation-origin';
import { canSteerDelegatedChild, originReturnNoteKey } from '../agent-chat-delegation-origin';
import { AgentChatHandBackButton } from '../hand-back/agent-chat-hand-back-button';
import { AgentChatTakenOverDetail as TakenOverDetail } from '../hand-back/agent-chat-taken-over-detail';
import { useDelegationOrigin } from '../hooks/use-delegation-origin';
import { AgentChatDelegationSteerRow } from './agent-chat-delegation-steer-row';
import { AgentChatOriginParentLink } from './agent-chat-origin-parent-link';

/**
 * What a not-yet-taken-over origin row says after the parent's name: that the result goes back on its own, that the
 * Agent which delegated this is answering a question or deciding a permission request, or (amber) that it is the user's
 * to answer.
 */
function OriginReturnNote({
    hasApproval,
    isEscalated,
    isWaitingOnParent,
    title,
}: {
    hasApproval: boolean;
    isEscalated: boolean;
    isWaitingOnParent: boolean;
    title: string;
}) {
    const { t } = useTranslation();
    const text = t(originReturnNoteKey({ hasApproval, isEscalated, isWaitingOnParent }), {
        title,
    });
    return isEscalated ? <span className="text-warning">{text}</span> : text;
}

/**
 * The left side of a not-yet-taken-over origin row: who delegated, the preset, and what happens to the result.
 */
function DelegatedSummary({
    isEscalated,
    origin,
    task,
    title,
}: {
    isEscalated: boolean;
    origin: DelegationOrigin;
    task: ReturnType<typeof useDelegationOrigin>['task'];
    title: string;
}) {
    const { t } = useTranslation();
    return (
        <span className="min-w-0">
            <span className="text-foreground">{t('delegation.origin.from')}</span>{' '}
            <AgentChatOriginParentLink
                isArchived={origin.isParentArchived}
                parentId={origin.parent.id}
                title={title}
            />
            {(task?.selection?.preset ?? task?.selection?.type) && ' '}
            <DelegationPresetChip isDetailVisible selection={task?.selection} />
            {!origin.isParentArchived && (
                <>
                    {' · '}
                    <OriginReturnNote
                        hasApproval={task?.approval !== undefined}
                        isEscalated={isEscalated}
                        isWaitingOnParent={origin.isWaitingOnParent}
                        title={title}
                    />
                </>
            )}
        </span>
    );
}

function OriginActions({
    canSteer,
    delegationId,
    isBusy,
    isSteerOpen,
    onToggleSteer,
    origin,
    sessionId,
    terminalId,
    title,
}: {
    canSteer: boolean;
    delegationId: string | undefined;
    isBusy: boolean;
    isSteerOpen: boolean;
    onToggleSteer: () => void;
    origin: DelegationOrigin;
    sessionId: string | undefined;
    terminalId: string;
    title: string;
}) {
    const { t } = useTranslation();
    const [isDetaching, setIsDetaching] = useState(false);
    const handleDetach = () => {
        if (!sessionId || isDetaching) return;
        setIsDetaching(true);
        void detachDelegatedSession(sessionId, title).finally(() => setIsDetaching(false));
    };
    return (
        <>
            {canSteer && (
                <Tooltip content={t('delegation.origin.steerTooltip')}>
                    <Button
                        aria-expanded={isSteerOpen}
                        className="flex-none"
                        data-agent-chat-delegation-steer-button=""
                        size="sm"
                        variant="secondary"
                        onClick={onToggleSteer}
                    >
                        {t('delegation.origin.steer')}
                    </Button>
                </Tooltip>
            )}
            {origin.isTakenOver && (
                <AgentChatHandBackButton
                    delegationId={delegationId}
                    isBusy={isBusy}
                    origin={origin}
                    terminalId={terminalId}
                    title={title}
                />
            )}
            {sessionId && (
                <Tooltip content={t('delegation.origin.detachTooltip')}>
                    <Button
                        aria-disabled={isDetaching}
                        className="flex-none"
                        data-agent-chat-delegation-detach-button=""
                        size="sm"
                        variant="ghost"
                        onClick={handleDetach}
                    >
                        {t('delegation.origin.detach')}
                    </Button>
                </Tooltip>
            )}
        </>
    );
}

/**
 * The first row of the composer strip in a Chat another Session delegated its work to: who delegated, that the result
 * goes back on its own. The parent's name, said once, is the way back to that Session. Until the user takes the Session
 * over it also warns that sending a message, Stop, or Rewind here does so; afterwards it says the replies no longer go
 * back, with a Hand back button whose tooltip explains when it cannot work. An archived parent keeps Hand back disabled
 * and hides the auto-return note while still letting the link restore and open it. Renders nothing for a hand-off, an
 * unrelated Session, or a parent that is gone.
 *
 * Not collapsible: it is the Session's standing context, and folding it would hide the warning exactly when it matters.
 */
export function AgentChatDelegationOriginRow({
    isBusy,
    terminalId,
}: {
    /**
     * Whether this Chat is in a turn or holds queued messages, which blocks handing the Session back.
     */
    isBusy: boolean;
    terminalId: string;
}) {
    const { t } = useTranslation();
    const [isSteering, setIsSteering] = useState(false);
    const { origin, task } = useDelegationOrigin(terminalId);
    const sessionId = useTerminal(terminalId)?.sessionId;
    const session = useSessionById(sessionId);
    const project = useProjectById(session?.projectId);
    if (!origin) return null;
    const title = sessionTitleForDisplay(origin.parent.title, t);
    const isEscalated = !origin.isTakenOver && task?.waitingOn === 'user';
    const canSteer = canSteerDelegatedChild({ isBusy, origin, task });
    const isSteerOpen = isSteering && canSteer && task?.delegationId !== undefined;
    return (
        <div
            className="flex min-w-0 flex-col gap-0.5 border-0 border-b border-solid border-border px-3 py-1.5 text-xs leading-5 text-muted"
            data-agent-chat-composer-strip-row=""
            data-agent-chat-delegation-origin={origin.isTakenOver ? 'taken-over' : 'delegated'}
        >
            <span className="flex min-w-0 items-center gap-2">
                <Forward aria-hidden="true" className="size-3.5 shrink-0" />
                {origin.isTakenOver ? (
                    <span className="min-w-0 flex-1 truncate">
                        <span className="text-foreground">{t('delegation.origin.takenOver')}</span>
                        {' · '}
                        <TakenOverDetail
                            isBusy={isBusy}
                            origin={origin}
                            terminalId={terminalId}
                            title={title}
                        />
                    </span>
                ) : (
                    <span className="min-w-0 flex-1">
                        <DelegatedSummary
                            isEscalated={isEscalated}
                            origin={origin}
                            task={task}
                            title={title}
                        />
                    </span>
                )}
                <OriginActions
                    canSteer={canSteer}
                    delegationId={task?.delegationId}
                    isBusy={isBusy}
                    isSteerOpen={isSteerOpen}
                    origin={origin}
                    sessionId={sessionId}
                    terminalId={terminalId}
                    title={title}
                    onToggleSteer={() => setIsSteering((open) => !open)}
                />
            </span>
            {!origin.isTakenOver && !origin.isParentArchived && (
                <span className="min-w-0 pl-5">{t('delegation.origin.hint')}</span>
            )}
            {isSteerOpen && (
                <AgentChatDelegationSteerRow
                    delegationId={task.delegationId!}
                    onClose={() => setIsSteering(false)}
                />
            )}
            {task && <DelegationQuestionCard className="pl-5" entry={task} parentTitle={title} />}
            {task && (
                <DelegationRetryControls
                    className="pl-5"
                    entry={task}
                    projectId={session?.projectId}
                    projectTitle={project?.title ?? ''}
                    sessionTitle={sessionTitleForDisplay(session?.title ?? '', t)}
                />
            )}
        </div>
    );
}
