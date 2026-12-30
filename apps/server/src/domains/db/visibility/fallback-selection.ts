import type { ProjectRecord, SessionRecord } from '@caxri/protocol';
import {
    compareSessionPinnedOrder,
    compareSessionSidebarOrder,
    isPinnedSession,
    isTopLevelProject,
} from '@caxri/protocol';

import { isWaitingOnUser, MAX_CREATOR_WALK } from './retired-sessions';

export interface FallbackSelection {
    projectId: string | null;
    sessionId: string | null;
}

export interface FallbackSelectionContext {
    /**
     * Delegated Sessions the user took over and has not handed back (`control === 'human'`), which hold an ordinary row
     * instead of nesting or retiring under their creator.
     */
    humanControlledSessionIds?: ReadonlySet<string>;
    /**
     * Resolves a creator outside the candidate Project's own Session list (e.g. a cross-Project delegation chain).
     * Returns `undefined` when missing or in a hidden/system Project so the rule matches `listVisibleSessions`.
     */
    lookupSession?: (sessionId: string) => SessionRecord | undefined;
}

/**
 * Whether a fallback selection may land on `session`. A `consult` Session whose creator still exists has no Projects
 * tree row of its own (issue #3942). An unpinned, non-taken-over `delegated` Session is likewise excluded when it nests
 * under an active visible host or retires under an archived one (issues #4067 and #4471); the Renderer keeps a row for
 * whatever is selected, so landing on one resurrected it in the sidebar.
 */
function isFallbackCandidate(
    session: SessionRecord,
    sessionsById: ReadonlyMap<string, SessionRecord>,
    context?: FallbackSelectionContext,
): boolean {
    if (session.archivedAt !== undefined) return false;
    if (session.createdBySessionId === undefined || session.detachedAt !== undefined) return true;
    if (session.createdByRelation === 'consult') return false;
    if (session.createdByRelation !== 'delegated') return true;
    if (isPinnedSession(session) || context?.humanControlledSessionIds?.has(session.id))
        return true;
    const resolve = (sessionId: string): SessionRecord | undefined =>
        context?.lookupSession ? context.lookupSession(sessionId) : sessionsById.get(sessionId);
    const seen = new Set([session.id]);
    let current = session;
    let depth = 0;
    while (current.createdBySessionId !== undefined) {
        const creatorId = current.createdBySessionId;
        if (depth >= MAX_CREATOR_WALK || seen.has(creatorId)) return true;
        const creator = resolve(creatorId);
        // At depth > 0, `current` is an unarchived visible ancestor whose own creator is missing, so `current` holds
        // an ordinary row and `session` nests under it (matching `resolveHostId` in `delegated-placement.ts`).
        if (creator === undefined) return depth === 0;
        if (creator.archivedAt !== undefined) return isWaitingOnUser(session);
        const isCreatorNests =
            creator.createdBySessionId !== undefined &&
            creator.detachedAt === undefined &&
            (creator.createdByRelation === 'consult' ||
                (creator.createdByRelation === 'delegated' &&
                    !isPinnedSession(creator) &&
                    !context?.humanControlledSessionIds?.has(creator.id)));
        if (!isCreatorNests) return false;
        seen.add(creator.id);
        current = creator;
        depth += 1;
    }
    return false;
}

/**
 * Picks the newest Session with a Projects tree row using the same deterministic comparison policy as the Renderer.
 */
export function firstActiveSession(
    records: SessionRecord[],
    excludedSessionId?: string,
    context?: FallbackSelectionContext,
): SessionRecord | undefined {
    const sessionsById = new Map(records.map((session) => [session.id, session]));
    return records
        .filter(
            (session) =>
                session.id !== excludedSessionId &&
                isFallbackCandidate(session, sessionsById, context),
        )
        .toSorted(compareSessionSidebarOrder)
        .at(0);
}

/**
 * Picks the Session a window lands on after `removed` leaves its Project's sidebar list: the row right below it, else
 * the row right above it, else the first remaining Session. Only rows in the same sidebar group count as neighbors,
 * because a pinned Session renders in the Pinned group rather than under its Project, so the next row the user sees
 * after an unpinned Session is never a pinned one. A consult or delegated Session with no row of its own is skipped
 * (see {@link isFallbackCandidate}).
 */
export function adjacentActiveSession(
    records: SessionRecord[],
    removed: SessionRecord,
    context?: FallbackSelectionContext,
): SessionRecord | undefined {
    const pinned = isPinnedSession(removed);
    const sessionsById = new Map(records.map((session) => [session.id, session]));
    const group = records
        .filter(
            (session) =>
                session.id === removed.id ||
                (isFallbackCandidate(session, sessionsById, context) &&
                    isPinnedSession(session) === pinned),
        )
        .toSorted(pinned ? compareSessionPinnedOrder : compareSessionSidebarOrder);
    const index = group.findIndex((session) => session.id === removed.id);
    return (
        group.at(index + 1) ??
        (index > 0 ? group.at(index - 1) : undefined) ??
        firstActiveSession(records, removed.id, context)
    );
}

/**
 * Picks the Project a fallback selection may land on. An auto-registered worktree Project (`ownerProjectId` set) and a
 * hidden Project are deliberately skipped: the PrimarySidebar never renders either, so selecting one would leave the
 * user with no highlighted Project row and no obvious way back.
 */
export function firstSelectableProject(
    records: readonly ProjectRecord[],
): ProjectRecord | undefined {
    return records.find((project) => isTopLevelProject(project) && project.hiddenAt === undefined);
}

/**
 * Picks the next Project/Session pair to select after the currently selected target is deleted. Both Project deletion
 * and Session deletion feed their already-scoped fallback candidate through this one rule instead of maintaining two
 * near-identical selection algorithms: a candidate Session (already ordered/scoped by the caller) wins outright;
 * otherwise fall back to `fallbackProjectId`.
 */
export function selectFallbackAfterDeletion(
    fallbackSession: SessionRecord | undefined,
    fallbackProjectId: string | null,
): FallbackSelection {
    return {
        projectId: fallbackSession?.projectId ?? fallbackProjectId,
        sessionId: fallbackSession?.id ?? null,
    };
}
