import type { CSSProperties } from 'react';

import { Archive, ListTodo } from 'lucide-react';

import { executeCommand } from '../../commands/execute';
import { CaxriLogo } from '../../components/caxri-logo';
import { CommandTooltip } from '../../components/command-tooltip';
import { Button } from '../../components/ui/button';
import { Tooltip } from '../../components/ui/tooltip';
import { useTranslation } from '../../i18n';
import { setArchivedSessionsOpen } from '../../stores/dialogs';
import { useAgentAttentionCount } from '../agent-activity/hooks/use-agent-attention-count';
import { RecentChattedPopover } from './recent-chatted/recent-chatted-popover';
import { SessionHistoryNavigation } from './session-history-navigation';

const NO_DRAG = { WebkitAppRegion: 'no-drag' } as CSSProperties;

/**
 * Past this the tally stops being readable at 10px and starts being a shape.
 */
const MAX_BADGE_COUNT = 99;

/**
 * The Activity queue's own tally, mounted only while the queue is showing.
 *
 * In the Project tree a permanent count competed for attention after the user had deliberately chosen the tree, whose
 * Project headings already carry their own attention dot. Mounting it only in Activity mode also keeps the tree from
 * subscribing to the attention count. {@link useAgentAttentionCount} counts the Sessions with Pending Attention through
 * the same grouping the queue's "Needs attention" group uses, so the two agree.
 */
function ActivityAttentionBadge() {
    const attentionCount = useAgentAttentionCount();
    const { t } = useTranslation();
    const badge = attentionCount > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : String(attentionCount);

    return (
        <>
            {attentionCount > 0 && (
                <span
                    aria-hidden="true"
                    className="primary-sidebar-activity-badge absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-badge px-1 text-[10px] leading-none font-semibold text-badge-foreground tabular-nums ring-2 ring-surface"
                    data-activity-badge={badge}
                >
                    {badge}
                </span>
            )}
            {/* The badge is `aria-hidden` because "3" alone says nothing; the count reaches assistive technology
                here instead, where it can carry its own noun. */}
            <span className="sr-only">
                {attentionCount === 0
                    ? t('primarySidebar.header.attentionNone')
                    : t(
                          attentionCount === 1
                              ? 'primarySidebar.header.attentionOne'
                              : 'primarySidebar.header.attentionOther',
                          { count: attentionCount },
                      )}
            </span>
        </>
    );
}

/**
 * Switches the side bar between the Project tree and the Activity queue; in Activity mode it also carries the queue's
 * tally ({@link ActivityAttentionBadge}).
 */
function ActivityModeToggle({ isActivityMode }: { isActivityMode: boolean }) {
    const { t } = useTranslation();

    return (
        <CommandTooltip commandId="primarySidebar.toggleActivity">
            <Button
                className="primary-sidebar-activity-toggle relative text-muted enabled:hover:text-foreground aria-pressed:bg-list-active-selection-background aria-pressed:text-foreground"
                size="icon"
                variant="ghost"
                aria-label={t(
                    isActivityMode
                        ? 'primarySidebar.header.showProjects'
                        : 'primarySidebar.header.showActivity',
                )}
                aria-pressed={isActivityMode}
                data-activity-mode={isActivityMode}
                onClick={() => executeCommand('primarySidebar.toggleActivity')}
            >
                {/*
                 * A to-do list, because the button swaps the side bar to a queue of Sessions ordered by what is still on
                 * the user's plate. Neither notification picture fits: the status bar's `Bell`
                 * (`features/toasts/notification-center.tsx`) holds app notifications, and `Inbox` already marks the
                 * Peer Inbox's held peer messages (the status bar's `peer-approval-chip.tsx` and the waiting list in
                 * `features/agent-inbox/`).
                 */}
                <ListTodo size={14} />
                {isActivityMode && <ActivityAttentionBadge />}
            </Button>
        </CommandTooltip>
    );
}

export function PrimarySidebarHeader({
    archivedCount,
    hasNavigationRail = false,
    isActivityMode,
    isFullScreen,
}: {
    archivedCount: number;
    hasNavigationRail?: boolean;
    isActivityMode: boolean;
    isFullScreen: boolean;
}) {
    const { t } = useTranslation();
    const archivedLabel = t('primarySidebar.footer.archivedAriaLabel', { count: archivedCount });
    const leadingPadding = isFullScreen
        ? hasNavigationRail
            ? 'pl-(--navigation-rail-inset)'
            : 'pl-3'
        : 'pl-(--traffic-light-header-inset)';

    return (
        <div
            className={`primary-sidebar-title flex h-9 items-center py-0 pr-2 font-semibold ${leadingPadding}`}
            style={{ WebkitAppRegion: 'drag' } as CSSProperties}
        >
            {isFullScreen && !hasNavigationRail && <CaxriLogo className="mr-2" />}
            <div className="flex items-center gap-0.5" style={NO_DRAG}>
                <SessionHistoryNavigation />
                <RecentChattedPopover />
            </div>
            {/*
             * The header is the window's drag region, so anything clickable inside it has to opt out or the pointer
             * moves the window instead. `SessionHistoryNavigation` carries its own opt-out for the same reason.
             */}
            <div className="ml-auto flex items-center gap-0.5" style={NO_DRAG}>
                <Tooltip content={archivedLabel}>
                    <Button
                        aria-label={archivedLabel}
                        className="archived-sessions-entry text-muted enabled:hover:text-foreground"
                        size="icon"
                        variant="ghost"
                        onClick={() => setArchivedSessionsOpen(true)}
                    >
                        <Archive aria-hidden="true" size={14} />
                    </Button>
                </Tooltip>
                <ActivityModeToggle isActivityMode={isActivityMode} />
            </div>
        </div>
    );
}
