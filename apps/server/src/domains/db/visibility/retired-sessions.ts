import type { SessionRecord } from '@caxri/protocol';
import { isPinnedSession } from '@caxri/protocol';

/**
 * Longest creator chain walked when classifying nested `consult` and `delegated` Sessions; matches
 * `delegated-placement.ts` in the Renderer so both sides agree on which Sessions retire with an archived host.
 */
const MAX_CREATOR_WALK = 16;

function isWaitingOnUser(
    session: Pick<
        SessionRecord,
        'agentActivityState' | 'hasPendingAttention' | 'lastAttentionKind'
    >,
): boolean {
    return (
        session.agentActivityState === 'waiting' ||
        (session.hasPendingAttention && session.lastAttentionKind === 'waiting')
    );
}

function canNestWithoutTakeover(session: SessionRecord): boolean {
    if (session.createdBySessionId === undefined) return false;
    if (session.createdByRelation === 'consult') return true;
    return session.createdByRelation === 'delegated' && !isPinnedSession(session);
}

function hasArchivedCreatorChain(
    session: SessionRecord,
    sessionsById: ReadonlyMap<string, SessionRecord>,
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
            session.createdBySessionId === undefined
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
    return { excludedRetiredConsultIds, slimmedSessionIds };
}

/**
 * IDs of unarchived Sessions retired under an archived host (excluding any that are currently working or waiting on the
 * user), so `listWorkSummaryRows` skips loading their Terminals.
 */
export function listRetiredWorkSummarySessionIds(
    sessions: readonly SessionRecord[],
    archivedSessionIds: ReadonlySet<string>,
): ReadonlySet<string> {
    const { excludedRetiredConsultIds, slimmedSessionIds } = classifySessionsForBootstrap(
        sessions,
        new Set(),
        archivedSessionIds,
    );
    const retired = new Set<string>(excludedRetiredConsultIds);
    const sessionsById = new Map(sessions.map((session) => [session.id, session]));
    for (const id of slimmedSessionIds) {
        const session = sessionsById.get(id);
        if (session?.createdByRelation === 'delegated') retired.add(id);
    }
    return retired;
}
