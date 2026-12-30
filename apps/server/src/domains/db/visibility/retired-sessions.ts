import type { SessionRecord } from '@caxri/protocol';
import { isPinnedSession } from '@caxri/protocol';

/**
 * Longest creator chain walked when classifying nested `consult` and `delegated` Sessions; matches
 * `delegated-placement.ts` in the Renderer so both sides agree on which Sessions retire with an archived host.
 */
export const MAX_CREATOR_WALK = 16;

type RetiredSessionCandidate = Pick<SessionRecord, 'archivedAt' | 'id'> &
    Partial<
        Pick<
            SessionRecord,
            | 'agentActivityState'
            | 'createdByRelation'
            | 'createdBySessionId'
            | 'detachedAt'
            | 'hasPendingAttention'
            | 'lastAttentionKind'
            | 'pinnedAt'
        >
    >;

export function isWaitingOnUser(session: RetiredSessionCandidate): boolean {
    return (
        session.agentActivityState === 'waiting' ||
        (session.hasPendingAttention === true && session.lastAttentionKind === 'waiting')
    );
}

function canNestWithoutTakeover(session: RetiredSessionCandidate): boolean {
    if (session.createdBySessionId === undefined || session.detachedAt !== undefined) return false;
    if (session.createdByRelation === 'consult') return true;
    return session.createdByRelation === 'delegated' && !isPinnedSession(session);
}

function hasArchivedCreatorChain(
    session: RetiredSessionCandidate,
    sessionsById: ReadonlyMap<string, RetiredSessionCandidate>,
    archivedSessionIds: ReadonlySet<string>,
): boolean {
    const seen = new Set([session.id]);
    let current = session;
    while (current.createdBySessionId !== undefined && seen.size <= MAX_CREATOR_WALK) {
        const creatorId = current.createdBySessionId;
        if (seen.has(creatorId)) return false;
        if (archivedSessionIds.has(creatorId)) return true;
        const creator = sessionsById.get(creatorId);
        if (!creator) return false;
        if (creator.archivedAt !== undefined) return true;
        if (!canNestWithoutTakeover(creator)) return false;
        seen.add(creator.id);
        current = creator;
    }
    return false;
}

export interface SessionSnapshotClassification {
    /**
     * Unarchived `consult` Sessions whose nesting chain ends at an archived host (and that are neither open nor active
     * nor waiting on the user). Omitted from `app.bootstrap` because they have no row in Sidebar, Activity, or Archived
     * Sessions; selecting or unarchiving their host restores them.
     */
    readonly excludedRetiredConsultIds: ReadonlySet<string>;
    /**
     * Unarchived Sessions kept as `SessionRecord` entries for palette/side-view lookup whose full `TerminalRecord` and
     * `SessionState` rows are withheld (retired `delegated` children and idle hidden `consult` Sessions). Selecting one
     * triggers a targeted `app.bootstrap` refresh that brings back its full records.
     */
    readonly slimmedSessionIds: ReadonlySet<string>;
}

function preserveConsultAncestors(
    session: RetiredSessionCandidate,
    sessionsById: ReadonlyMap<string, RetiredSessionCandidate>,
    archivedSessionIds: ReadonlySet<string>,
    excludedRetiredConsultIds: Set<string>,
    slimmedSessionIds: Set<string>,
): void {
    const seen = new Set([session.id]);
    let current = session;
    while (current.createdBySessionId !== undefined && seen.size <= MAX_CREATOR_WALK) {
        const creatorId = current.createdBySessionId;
        if (seen.has(creatorId)) return;
        if (excludedRetiredConsultIds.delete(creatorId)) slimmedSessionIds.add(creatorId);
        const creator = sessionsById.get(creatorId);
        if (!creator || creator.archivedAt !== undefined || archivedSessionIds.has(creatorId))
            return;
        seen.add(creatorId);
        current = creator;
    }
}

/**
 * Classifies unarchived Sessions for `app.bootstrap` slimming and `listWorkSummaryRows` filtering. Open Sessions are
 * never excluded or slimmed.
 */
export function classifySessionsForBootstrap(
    sessions: readonly SessionRecord[],
    openSessionIds: ReadonlySet<string>,
    archivedSessionIds: ReadonlySet<string>,
): SessionSnapshotClassification {
    const sessionsById = new Map(sessions.map((session) => [session.id, session]));
    const excludedRetiredConsultIds = new Set<string>();
    const slimmedSessionIds = new Set<string>();
    for (const session of sessions) {
        if (
            session.archivedAt !== undefined ||
            archivedSessionIds.has(session.id) ||
            openSessionIds.has(session.id) ||
            session.createdBySessionId === undefined ||
            session.detachedAt !== undefined
        )
            continue;
        const isActive = session.agentActivityState === 'running' || isWaitingOnUser(session);
        if (isActive) continue;
        if (session.createdByRelation === 'consult') {
            if (hasArchivedCreatorChain(session, sessionsById, archivedSessionIds))
                excludedRetiredConsultIds.add(session.id);
            else slimmedSessionIds.add(session.id);
        } else if (
            session.createdByRelation === 'delegated' &&
            !isPinnedSession(session) &&
            hasArchivedCreatorChain(session, sessionsById, archivedSessionIds)
        ) {
            slimmedSessionIds.add(session.id);
        }
    }
    /**
     * Keep any retired `consult` that another included active Session still points to along its `createdBySessionId`
     * chain. Dropping that intermediate link breaks the Renderer's `hasArchivedHost` walk and surfaces the descendant
     * as an ordinary top-level row. Kept links remain slimmed so they carry no full TerminalRecord or SessionState.
     */
    if (excludedRetiredConsultIds.size > 0) {
        for (const session of sessions) {
            if (
                session.archivedAt !== undefined ||
                archivedSessionIds.has(session.id) ||
                excludedRetiredConsultIds.has(session.id)
            )
                continue;
            preserveConsultAncestors(
                session,
                sessionsById,
                archivedSessionIds,
                excludedRetiredConsultIds,
                slimmedSessionIds,
            );
        }
    }
    return { excludedRetiredConsultIds, slimmedSessionIds };
}

/**
 * Unarchived `consult` and unpinned `delegated` Sessions whose creator chain reaches an archived host, excluding
 * anything still running, waiting on the user, or pinned.
 */
export function listRetiredChildSessionIds(
    sessions: readonly RetiredSessionCandidate[],
    archivedSessionIds: ReadonlySet<string> = new Set(),
): Set<string> {
    const sessionsById = new Map(sessions.map((session) => [session.id, session]));
    const retired = new Set<string>();
    for (const session of sessions) {
        if (
            session.archivedAt !== undefined ||
            archivedSessionIds.has(session.id) ||
            session.createdBySessionId === undefined
        )
            continue;
        if (session.agentActivityState === 'running' || isWaitingOnUser(session)) continue;
        if (!canNestWithoutTakeover(session)) continue;
        if (hasArchivedCreatorChain(session, sessionsById, archivedSessionIds))
            retired.add(session.id);
    }
    return retired;
}

/**
 * IDs of unarchived Sessions retired under an archived host (excluding any that are currently working or waiting on the
 * user), so `listWorkSummaryRows` skips loading their Terminals.
 */
export function listRetiredWorkSummarySessionIds(
    sessions: readonly SessionRecord[],
    archivedSessionIds: ReadonlySet<string>,
): ReadonlySet<string> {
    return listRetiredChildSessionIds(sessions, archivedSessionIds);
}
