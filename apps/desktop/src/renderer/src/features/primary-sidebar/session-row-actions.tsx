import type { SessionRecord } from '@caxri/protocol';
import { isPinnedSession } from '@caxri/protocol';
import { Archive, Pin, PinOff } from 'lucide-react';

import { NEUTRAL_FOCUS_RING_CLASS_NAME } from '../../components/ui/button';
import { Tooltip } from '../../components/ui/tooltip';
import { useTranslation } from '../../i18n';
import { archiveSession } from '../session/session-archive-commands';
import { setSessionPinned } from '../session/session-commands';
import { sessionTitleForDisplay } from '../session/session-title';

/**
 * The Session hover-action chip, shared with the Activity row's mark-read button so a Session's pointer actions look
 * the same in either body of the Primary Side Bar. At rest it is a bare glyph on the hovered row, as in Codex's
 * sidebar; an opaque tile beside the title's fade read as a block covering the text. Only the pointed button fills.
 */
export const sessionRowActionButton = `grid size-5 cursor-pointer place-items-center rounded border-0 bg-transparent p-0 text-muted hover:bg-elevated hover:text-foreground ${NEUTRAL_FOCUS_RING_CLASS_NAME}`;

/**
 * The Session row's hover actions. Both buttons are `tabIndex={-1}`: the tree has one roving Tab stop, and the keyboard
 * reaches Archive through `Delete` and the pin through the row's context menu.
 *
 * `right-1` plus two `size-5` buttons and `gap-0.5` is 2.875rem. The owning `.session-row` publishes that width as
 * `--session-hover-actions`, and the card reserves it on hover so overflowing titles fade before this cluster instead
 * of painting through the transparent Lucide strokes.
 */
export function SessionRowActions({
    onHoverChange,
    session,
}: {
    onHoverChange?: (isHovered: boolean) => void;
    session: SessionRecord;
}) {
    return (
        <div
            className="session-row-actions pointer-events-none absolute top-1/2 right-1 z-10 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover/session-row:pointer-events-auto group-hover/session-row:opacity-100"
            onPointerEnter={() => onHoverChange?.(true)}
            onPointerLeave={() => onHoverChange?.(false)}
        >
            <SessionPinButton session={session} />
            <SessionArchiveButton deleteArchives session={session} />
        </div>
    );
}

/**
 * The hover Archive chip, shared by the Project tree row and the Activity Needs attention row. `deleteArchives` names
 * Delete as its shortcut where that key archives (the Project tree); in Activity, Delete marks the row Done instead, so
 * the chip there advertises no key.
 */
export function SessionArchiveButton({
    deleteArchives = false,
    session,
}: {
    deleteArchives?: boolean;
    session: Pick<SessionRecord, 'id' | 'title'>;
}) {
    const { t } = useTranslation();
    return (
        <Tooltip
            content={t('primarySidebar.sessionRow.archive')}
            shortcut={deleteArchives ? 'delete' : undefined}
        >
            <button
                type="button"
                className={`${sessionRowActionButton} session-archive-button`}
                aria-label={t('primarySidebar.sessionRow.archiveAriaLabel', {
                    title: sessionTitleForDisplay(session.title, t),
                })}
                aria-keyshortcuts={deleteArchives ? 'Delete' : undefined}
                tabIndex={-1}
                onClick={(event) => {
                    event.stopPropagation();
                    archiveSession(session.id);
                }}
            >
                <Archive aria-hidden="true" size={12} />
            </button>
        </Tooltip>
    );
}

/**
 * The Project tree row's hover Pin/Unpin chip. The Activity row deliberately has none; it pins through the context menu
 * (see `docs/activity-view.md`).
 */
function SessionPinButton({ session }: { session: SessionRecord }) {
    const pinned = isPinnedSession(session);
    const { t } = useTranslation();
    return (
        <Tooltip
            content={t(
                pinned ? 'primarySidebar.sessionMenu.unpin' : 'primarySidebar.sessionMenu.pin',
            )}
        >
            <button
                type="button"
                className={`${sessionRowActionButton} aria-pressed:text-accent`}
                aria-label={t('primarySidebar.sessionRow.pinAriaLabel', {
                    title: sessionTitleForDisplay(session.title, t),
                })}
                aria-pressed={pinned}
                tabIndex={-1}
                onClick={(event) => {
                    event.stopPropagation();
                    setSessionPinned(session.id, !pinned);
                }}
            >
                {pinned ? <PinOff size={12} /> : <Pin size={12} />}
            </button>
        </Tooltip>
    );
}
