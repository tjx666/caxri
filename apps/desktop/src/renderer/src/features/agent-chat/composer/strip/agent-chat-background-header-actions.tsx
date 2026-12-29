import { History, Square } from 'lucide-react';

import { Button, FOCUS_RING_CLASS_NAME } from '../../../../components/ui/button';
import { Spinner } from '../../../../components/ui/spinner';
import { Tooltip } from '../../../../components/ui/tooltip';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../lib/utilities';
import {
    agentChatTaskKey,
    stopAgentChatTasks,
    useAgentChatTaskStopStore,
} from '../../agent-chat-commands';

/**
 * Hidden until the pointer or focus is on the header (its `group`), so the header reads as status rather than a
 * toolbar. The actions sit in an overlay container so they take zero width at rest and stay in the tab order, keeping
 * collapsed status text readable on narrow panes without dropping keyboard access.
 */
const HOVER_ACTION_CLASS_NAME = 'h-6 shrink-0 px-1.5 text-[11px] text-muted hover:text-foreground';

const HOVER_ACTIONS_OVERLAY_CLASS_NAME =
    'pointer-events-none absolute top-1/2 -translate-y-1/2 flex items-center opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 has-[[aria-busy="true"]]:pointer-events-auto has-[[aria-busy="true"]]:opacity-100';

/**
 * Stops every running background task that can be stopped. No confirmation, the same as each task's Stop. While every
 * stop is pending it spins, stays visible, and refuses clicks; `aria-disabled` rather than `disabled` keeps a keyboard
 * user's focus on it.
 */
function StopAllTasksButton({
    taskIds,
    terminalId,
}: {
    taskIds: readonly string[];
    terminalId: string;
}) {
    const { t } = useTranslation();
    const isStopping = useAgentChatTaskStopStore(({ stopping }) =>
        taskIds.every((taskId) => stopping.has(agentChatTaskKey(terminalId, taskId))),
    );
    // The list also holds delegated Sessions, which this never stops: the tooltip and the counted name say so.
    return (
        <Tooltip content={t('agentChat.tasks.stopAllDetail')}>
            <Button
                aria-busy={isStopping || undefined}
                aria-disabled={isStopping || undefined}
                aria-label={t('agentChat.tasks.stopAllLabel', { count: taskIds.length })}
                className={cn(
                    HOVER_ACTION_CLASS_NAME,
                    'gap-1 aria-busy:cursor-progress aria-busy:opacity-100',
                )}
                size="sm"
                variant="ghost"
                onClick={() => {
                    if (!isStopping) stopAgentChatTasks(terminalId, taskIds);
                }}
            >
                {isStopping ? (
                    <Spinner className="size-3" role="presentation" />
                ) : (
                    <Square aria-hidden="true" className="size-2 fill-current" />
                )}
                {t('agentChat.tasks.stopAll')}
            </Button>
        </Tooltip>
    );
}

/**
 * `N interrupted earlier`: the header's count of delegations interrupted before this window opened (for the user,
 * before Caxri reopened), which also shows or hides their rows. Always visible and last before the fold chevron, so it
 * holds the header's right edge.
 */
function EarlierInterruptionsToggle({
    count,
    isOpen,
    listId,
    onToggle,
}: {
    count: number;
    isOpen: boolean;
    listId: string;
    onToggle: () => void;
}) {
    const { t } = useTranslation();
    return (
        <Tooltip
            content={t(
                isOpen
                    ? 'agentChat.tasks.hideInterruptedEarlier'
                    : 'agentChat.tasks.showInterruptedEarlier',
            )}
        >
            <button
                aria-controls={listId}
                aria-expanded={isOpen}
                className={cn(
                    'flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded border-0 bg-transparent px-1.5 text-[12px] text-muted hover:text-foreground',
                    FOCUS_RING_CLASS_NAME,
                )}
                data-agent-chat-background-earlier=""
                type="button"
                onClick={onToggle}
            >
                <History aria-hidden="true" className="size-3.5 shrink-0" />
                {t('agentChat.tasks.interruptedEarlier', { count })}
            </button>
        </Tooltip>
    );
}

/**
 * Moves focus before a header dismiss button removes itself (and possibly the header), so keyboard focus never drops to
 * `document.body`. When no current rows stay but earlier interruptions remain, the fold toggle becomes disabled, so
 * focus moves to the earlier-interruptions toggle instead.
 */
function focusAfterHeaderDismiss(
    button: HTMLButtonElement,
    remainingCurrentCount: number,
    remainingEarlierCount: number,
): void {
    const section = button.closest('section');
    const target =
        remainingCurrentCount >= 2 || (remainingCurrentCount === 1 && remainingEarlierCount > 0)
            ? section?.querySelector<HTMLButtonElement>('[data-agent-chat-strip-fold]')
            : remainingEarlierCount > 0
              ? section?.querySelector<HTMLButtonElement>('[data-agent-chat-background-earlier]')
              : button
                    .closest('[data-agent-chat-composer-strip]')
                    ?.parentElement?.querySelector<HTMLElement>(
                        ':scope form [contenteditable="true"]',
                    );
    target?.focus();
}

/**
 * What the Background work header carries after its toggle, in this order so the always-visible count holds the right
 * edge: Dismiss interrupted (dismisses every earlier interruption, as each row's own dismiss would), Dismiss failed
 * (two or more failed background tasks), and Stop all (two or more running tasks can be stopped), all shown on hover or
 * focus, then the `N interrupted earlier` toggle.
 */
export function AgentChatBackgroundHeaderActions({
    currentCount,
    dismissibleTaskIds,
    earlierCount,
    hasBody,
    isEarlierShown,
    listId,
    stoppableTaskIds,
    terminalId,
    onClearEarlier,
    onDismissFailedTasks,
    onToggleEarlier,
}: {
    /**
     * How many rows are currently visible in the section (excluding collapsed earlier interruptions).
     */
    currentCount: number;
    dismissibleTaskIds: readonly string[];
    earlierCount: number;
    /**
     * Whether the parent header takes the hover wash (`StripSectionHeader`), so the overlay matches it on hover.
     */
    hasBody: boolean;
    isEarlierShown: boolean;
    listId: string;
    stoppableTaskIds: readonly string[];
    terminalId: string;
    onClearEarlier: () => void;
    onDismissFailedTasks: () => void;
    onToggleEarlier: () => void;
}) {
    const { t } = useTranslation();
    const hasHoverActions =
        earlierCount > 0 || dismissibleTaskIds.length >= 2 || stoppableTaskIds.length >= 2;
    if (!hasHoverActions) return null;
    return (
        <div className="relative flex shrink-0 items-center">
            <div
                className={cn(
                    HOVER_ACTIONS_OVERLAY_CLASS_NAME,
                    earlierCount > 0 ? 'right-full mr-0.5' : 'right-0',
                )}
            >
                <span
                    aria-hidden="true"
                    className="pointer-events-none relative h-7 w-3 shrink-0 bg-gradient-to-l from-surface to-transparent"
                >
                    {hasBody && (
                        <span className="absolute inset-0 bg-gradient-to-l from-list-hover-background to-transparent opacity-0 group-hover:opacity-100" />
                    )}
                </span>
                {/* Two-layer opaque backing: solid `bg-surface` prevents summary bleed-through under translucent list hover fills. */}
                <div className="flex h-7 items-center rounded-r bg-surface">
                    <div
                        className={cn(
                            'flex h-full items-center gap-0.5 rounded-r',
                            hasBody && 'group-hover:bg-list-hover-background',
                        )}
                    >
                        {earlierCount > 0 && (
                            <Tooltip content={t('agentChat.tasks.dismissInterruptedEarlierDetail')}>
                                <Button
                                    aria-label={t('agentChat.tasks.dismissInterruptedEarlier')}
                                    className={HOVER_ACTION_CLASS_NAME}
                                    size="sm"
                                    variant="ghost"
                                    onClick={(event) => {
                                        focusAfterHeaderDismiss(
                                            event.currentTarget,
                                            currentCount,
                                            0,
                                        );
                                        onClearEarlier();
                                    }}
                                >
                                    {t('agentChat.tasks.dismissAll')}
                                </Button>
                            </Tooltip>
                        )}
                        {dismissibleTaskIds.length >= 2 && (
                            <Tooltip content={t('agentChat.tasks.dismissFailedDetail')}>
                                <Button
                                    aria-label={t('agentChat.tasks.dismissFailedLabel', {
                                        count: dismissibleTaskIds.length,
                                    })}
                                    className={HOVER_ACTION_CLASS_NAME}
                                    size="sm"
                                    variant="ghost"
                                    onClick={(event) => {
                                        focusAfterHeaderDismiss(
                                            event.currentTarget,
                                            Math.max(0, currentCount - dismissibleTaskIds.length),
                                            earlierCount,
                                        );
                                        onDismissFailedTasks();
                                    }}
                                >
                                    {t('agentChat.tasks.dismissFailed')}
                                </Button>
                            </Tooltip>
                        )}
                        {stoppableTaskIds.length >= 2 && (
                            <StopAllTasksButton
                                taskIds={stoppableTaskIds}
                                terminalId={terminalId}
                            />
                        )}
                    </div>
                </div>
            </div>
            {earlierCount > 0 && (
                <EarlierInterruptionsToggle
                    count={earlierCount}
                    isOpen={isEarlierShown}
                    listId={listId}
                    onToggle={onToggleEarlier}
                />
            )}
        </div>
    );
}
