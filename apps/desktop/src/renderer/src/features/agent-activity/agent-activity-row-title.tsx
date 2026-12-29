import type { ReactNode, RefObject } from 'react';

import { cn } from '../../lib/utilities';
import type { SessionRenameController } from '../primary-sidebar/hooks/use-session-rename';
import { SessionRenameInput } from '../primary-sidebar/session-rename-input';

export function AgentActivityRowTitle({
    canSuggest,
    isRenaming,
    isUnread,
    markers,
    onMarkerHoverChange,
    onTitleHoverChange,
    rowId,
    sessionId,
    sessionRename,
    status,
    textReference,
    title,
    viewportReference,
}: {
    /**
     * Whether the Session has a primary Agent conversation for `Rename with AI` to name.
     */
    canSuggest: boolean;
    isRenaming: boolean;
    /**
     * The Session has not been read yet; its title is set heavier, which tells it apart from a read Needs attention row
     * that carries the same glyph.
     */
    isUnread: boolean;
    /**
     * Inline live signal and Caxri Bot markers rendered right after the title, matching `ActiveSessionRow`.
     */
    markers?: ReactNode;
    onMarkerHoverChange: (isHovered: boolean) => void;
    /**
     * The title's own hover state, distinct from the row's roving keyboard focus: `agent-activity-row-trigger.tsx` owns
     * the row-level focus half of the same `useSessionTitleScroll` reveal.
     */
    onTitleHoverChange: (isHovered: boolean) => void;
    rowId: string;
    sessionId: string;
    sessionRename: SessionRenameController;
    /**
     * The Session's lifecycle glyph, leading the title. It collapses to nothing for a settled Session, and the line's
     * gap only applies between rendered boxes, so an Idle title starts at the row's edge.
     */
    status?: ReactNode;
    textReference: RefObject<HTMLSpanElement | null>;
    title: string;
    viewportReference: RefObject<HTMLElement | null>;
}) {
    return (
        <span className="agent-activity-title-line flex min-w-0 items-center gap-1.5">
            {status}
            <span className="agent-activity-title-track group/activity-title flex min-w-0 flex-1 items-center">
                <AgentActivityRowTitleText
                    canSuggest={canSuggest}
                    isRenaming={isRenaming}
                    isUnread={isUnread}
                    onMarkerHoverChange={onMarkerHoverChange}
                    onTitleHoverChange={onTitleHoverChange}
                    rowId={rowId}
                    sessionId={sessionId}
                    sessionRename={sessionRename}
                    textReference={textReference}
                    title={title}
                    viewportReference={viewportReference}
                />
                {markers && (
                    <span
                        className="flex flex-none items-center gap-1 empty:hidden"
                        onPointerEnter={() => onMarkerHoverChange(true)}
                        onPointerLeave={() => onMarkerHoverChange(false)}
                    >
                        {markers}
                    </span>
                )}
            </span>
        </span>
    );
}

function AgentActivityRowTitleText({
    canSuggest,
    isRenaming,
    isUnread,
    onMarkerHoverChange,
    onTitleHoverChange,
    rowId,
    sessionId,
    sessionRename,
    textReference,
    title,
    viewportReference,
}: Omit<Parameters<typeof AgentActivityRowTitle>[0], 'markers' | 'status'>) {
    return (
        <span
            className={cn(
                'min-w-0 flex-1 text-xs text-foreground',
                isRenaming
                    ? 'flex'
                    : 'overflow-fade flex items-center [--overflow-fade-size:16px] group-has-[.session-signal-markers,.bot-session-marker]/activity-title:flex-initial group-has-[.session-signal-markers,.bot-session-marker]/activity-title:[--overflow-fade-size:14px]',
                isUnread && 'font-medium',
            )}
            onPointerEnter={isRenaming ? undefined : () => onMarkerHoverChange(false)}
        >
            {isRenaming ? (
                <SessionRenameInput
                    sessionId={sessionId}
                    title={title}
                    error={sessionRename.renameError}
                    value={sessionRename.renameValue}
                    focusInput={sessionRename.focusRenameInput}
                    onBlur={sessionRename.blurRename}
                    onChange={sessionRename.onRenameValueChange}
                    onCommit={sessionRename.commitRename}
                    onCancel={sessionRename.cancelRename}
                    onSuggest={() => sessionRename.suggestRename(sessionId, title, rowId)}
                    canSuggest={canSuggest}
                    suggesting={sessionRename.renameSuggestingSessionId === sessionId}
                />
            ) : (
                <>
                    <span
                        ref={viewportReference}
                        className="block max-w-full min-w-0 flex-none overflow-hidden whitespace-nowrap"
                        onPointerEnter={() => onTitleHoverChange(true)}
                        onPointerLeave={() => onTitleHoverChange(false)}
                    >
                        <span ref={textReference} className="block w-max max-w-full">
                            {title}
                        </span>
                    </span>
                    <span
                        aria-hidden="true"
                        className="hidden w-3.5 shrink-[100] group-has-[.session-signal-markers,.bot-session-marker]/activity-title:block"
                    />
                </>
            )}
        </span>
    );
}
