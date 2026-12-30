import type { ProjectRecord, SessionRecord, TerminalRecord } from '@caxri/protocol';
import { CaxriError, isPinnedSession, isTopLevelProject } from '@caxri/protocol';
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';

import { caxriBotProjectId } from './bot-rows';
import type { CaxriDatabaseConnection } from './database-connection';
import {
    effectiveWorkbenchRootProjectId,
    mapSession,
    sessionSelection,
    workbenchProjects,
} from './models/session-record';
import { mapTerminal } from './models/terminals';
import { reconcileOpenSessions } from './open-sessions';
import { sessions, terminals } from './schema';
import { sessionControls } from './visibility/delegation-control';
import type { FallbackSelectionContext } from './visibility/fallback-selection';
import {
    firstActiveSession,
    firstSelectableProject,
    selectFallbackAfterDeletion,
} from './visibility/fallback-selection';
import { listRetiredWorkSummarySessionIds, MAX_CREATOR_WALK } from './visibility/retired-sessions';

/**
 * Hides a top-level Project together with the worktree Projects registered on its behalf, keeping every row they own.
 * Returns the Sessions that left the Workbench so the caller can retire their runtime state. `ProjectsModel.create` is
 * what un-hides. Runs inside the caller's transaction.
 */
export function hideProject(
    database: CaxriDatabaseConnection,
    projectId: string,
    now: number,
): SessionRecord[] {
    const project = database.projects.get(projectId);
    if (!project) throw new CaxriError('NOT_FOUND', 'Project not found');
    if (!isTopLevelProject(project))
        throw new CaxriError('VALIDATION', 'Only a top-level Project can be hidden');
    const hiddenProjectIds = [
        projectId,
        ...database.projects.listOwnedBy(projectId).map((owned) => owned.id),
    ];
    for (const id of hiddenProjectIds) database.projects.setHidden(id, now);
    moveSelectionOffProjects(database, hiddenProjectIds);
    return hiddenProjectIds.flatMap((id) => database.sessions.list(id));
}

/**
 * True when adding `rootPath` again would un-hide a Project whose Sessions, including those of its owned worktree
 * Projects, still include an unarchived one. A hidden Project with nothing left to restore takes the first-add path.
 */
export function isRestorableProjectRoot(
    database: CaxriDatabaseConnection,
    rootPath: string,
): boolean {
    const project = database.projects.findByRootPath(rootPath);
    if (!project || !isTopLevelProject(project) || project.hiddenAt === undefined) return false;
    return [project, ...database.projects.listOwnedBy(project.id)].some(({ id }) =>
        database.sessions.list(id).some((session) => session.archivedAt === undefined),
    );
}

function excludedVisibleProjectIds(database: CaxriDatabaseConnection): Set<string> {
    const excludedProjectIds = new Set(database.projects.listHiddenIds());
    const botProjectId = caxriBotProjectId(database);
    if (botProjectId) excludedProjectIds.add(botProjectId);
    return excludedProjectIds;
}

/**
 * Projects the Workbench presents. Authorization and root identity still read the full Project list, because a hidden
 * row keeps its root registered for the moment it is added back. Caxri Bot's system Project is never presented: it
 * exists only to host Caxri Bot's Terminal in its own window.
 */
export function listVisibleProjects(database: CaxriDatabaseConnection): ProjectRecord[] {
    const botProjectId = caxriBotProjectId(database);
    return database.projects
        .list()
        .filter((project) => project.hiddenAt === undefined && project.id !== botProjectId);
}

function listVisibleTopLevelProjects(database: CaxriDatabaseConnection): ProjectRecord[] {
    const botProjectId = caxriBotProjectId(database);
    const topLevel = database.projects.listVisibleTopLevel();
    return botProjectId ? topLevel.filter((project) => project.id !== botProjectId) : topLevel;
}

function getVisibleProject(
    database: CaxriDatabaseConnection,
    id: string,
): ProjectRecord | undefined {
    const project = database.projects.get(id);
    if (!project || project.hiddenAt !== undefined) return undefined;
    return project.id === caxriBotProjectId(database) ? undefined : project;
}

function getVisibleSession(
    database: CaxriDatabaseConnection,
    id: string,
): SessionRecord | undefined {
    const session = database.sessions.get(id);
    if (!session) return undefined;
    return getVisibleProject(database, session.projectId) ? session : undefined;
}

/**
 * Sessions whose Project is not hidden. Anything that exists only to feed the Workbench (bootstrap, status polling,
 * pull-request lookup, CLI queries) reads this instead of the full Session list.
 */
export function listVisibleSessions(database: CaxriDatabaseConnection): SessionRecord[] {
    const excludedProjectIds = excludedVisibleProjectIds(database);
    const sessions = database.sessions.list();
    return excludedProjectIds.size === 0
        ? sessions
        : sessions.filter((session) => !excludedProjectIds.has(session.projectId));
}

/**
 * The Sessions a window may keep open: not archived and inside a Project the Workbench presents. Every writer and
 * pruner of `openSessionsByWindow` measures against this one definition.
 */
function listOpenableSessionIds(database: CaxriDatabaseConnection): Set<string> {
    return new Set(
        listVisibleSessions(database)
            .filter((session) => session.archivedAt === undefined)
            .map((session) => session.id),
    );
}

function collectDelegatedAncestors(
    candidate: SessionRecord,
    lookupSession: (sessionId: string) => SessionRecord | undefined,
    delegatedIds: Set<string>,
): void {
    delegatedIds.add(candidate.id);
    const seen = new Set([candidate.id]);
    let current = candidate;
    while (current.createdBySessionId !== undefined && seen.size <= MAX_CREATOR_WALK) {
        const creatorId = current.createdBySessionId;
        if (seen.has(creatorId)) return;
        const creator = lookupSession(creatorId);
        if (
            !creator ||
            creator.archivedAt !== undefined ||
            creator.createdBySessionId === undefined ||
            creator.detachedAt !== undefined
        )
            return;
        if (creator.createdByRelation === 'delegated' && !isPinnedSession(creator))
            delegatedIds.add(creator.id);
        else if (creator.createdByRelation !== 'consult') return;
        seen.add(creatorId);
        current = creator;
    }
}

/**
 * Builds cross-Project creator lookup and takeover state for fallback selection (`firstActiveSession`,
 * `adjacentActiveSession`). Returns `undefined` when no unarchived, unpinned `delegated` candidate exists so the common
 * case pays no extra SQLite queries.
 */
export function buildFallbackSelectionContext(
    database: CaxriDatabaseConnection,
    candidateSessions: readonly SessionRecord[],
): FallbackSelectionContext | undefined {
    const delegatedCandidates = candidateSessions.filter(
        (session) =>
            session.archivedAt === undefined &&
            session.detachedAt === undefined &&
            session.createdByRelation === 'delegated' &&
            session.createdBySessionId !== undefined &&
            !isPinnedSession(session),
    );
    if (delegatedCandidates.length === 0) return undefined;
    const excludedProjectIds = new Set(database.projects.listHiddenIds());
    const botProjectId = caxriBotProjectId(database);
    if (botProjectId) excludedProjectIds.add(botProjectId);
    const cache = new Map<string, SessionRecord | undefined>();
    const lookupSession = (sessionId: string): SessionRecord | undefined => {
        if (cache.has(sessionId)) return cache.get(sessionId);
        const found = database.sessions.get(sessionId);
        const visible = found && !excludedProjectIds.has(found.projectId) ? found : undefined;
        cache.set(sessionId, visible);
        return visible;
    };
    const delegatedIds = new Set<string>();
    for (const candidate of delegatedCandidates)
        collectDelegatedAncestors(candidate, lookupSession, delegatedIds);
    const controls = sessionControls(database, [...delegatedIds]);
    const humanControlledSessionIds = new Set<string>();
    for (const [sessionId, control] of controls)
        if (control === 'human') humanControlledSessionIds.add(sessionId);
    return { humanControlledSessionIds, lookupSession };
}

/**
 * Shared by deletion and hiding: every window that showed a Session of a now-gone Project moves to its neighbor in the
 * strip, else to the first Session of the first selectable Project that remains; when the selected Project is one of
 * `projectIds`, the global "last Project" cell follows the same fallback.
 *
 * Today the selection can only name the target Project itself: every writer of `lastSelectedProjectId` derives it from
 * a Session's own `projectId`, and `createSession` refuses owned Projects, so no Session ever lives in a worktree row.
 * The check still covers the whole cascaded set because comparing a handful of ids is free, while the failure it
 * prevents (the Renderer left pointing at a row that is gone) is one the caller cannot detect. Anything that later
 * makes an owned Project selectable is correct here by construction rather than by remembering to revisit this
 * fallback.
 */
export function moveSelectionOffProjects(
    database: CaxriDatabaseConnection,
    projectIds: readonly string[],
): void {
    const fallbackProject = firstSelectableProject(listVisibleProjects(database));
    const fallbackSessions = fallbackProject ? database.sessions.list(fallbackProject.id) : [];
    const fallbackSession = fallbackProject
        ? firstActiveSession(
              fallbackSessions,
              undefined,
              buildFallbackSelectionContext(database, fallbackSessions),
          )
        : undefined;
    reconcileOpenSessions(database, listOpenableSessionIds(database), () => fallbackSession?.id);
    const selectedProjectId = database.appState.get('lastSelectedProjectId');
    if (!selectedProjectId || !projectIds.includes(selectedProjectId)) return;
    const selection = selectFallbackAfterDeletion(fallbackSession, fallbackProject?.id ?? null);
    database.appState.set('lastSelectedProjectId', selection.projectId);
}

/**
 * Settles every window after a Session deletion: picks the first eligible remaining Session in `projectId` (or across
 * all visible Projects when none is selected), skipping nested and retired delegated children.
 */
export function reconcileWindowsAfterSessionDeletion(
    database: CaxriDatabaseConnection,
    projectId: string | null,
): void {
    const candidateSessions = projectId
        ? database.sessions.list(projectId)
        : listVisibleSessions(database);
    reconcileWindowsAfterRemoval(
        database,
        firstActiveSession(
            candidateSessions,
            undefined,
            buildFallbackSelectionContext(database, candidateSessions),
        ),
        projectId,
    );
}

/**
 * Settles every window after a Session left the Workbench (deleted or archived): a window whose active Session went
 * away moves to its neighbor in the strip, else to `fallback`, else to none. When any window lost its active Session
 * the global "last Project" cell follows the fallback the way a single selection used to.
 */
export function reconcileWindowsAfterRemoval(
    database: CaxriDatabaseConnection,
    fallback: SessionRecord | undefined,
    projectId: string | null,
): void {
    const { activeRemoved } = reconcileOpenSessions(
        database,
        listOpenableSessionIds(database),
        () => fallback?.id,
    );
    if (activeRemoved)
        database.appState.set(
            'lastSelectedProjectId',
            selectFallbackAfterDeletion(fallback, projectId).projectId,
        );
}

/**
 * Bound variables per `IN (...)` query, kept well below SQLite's limit.
 */
const ID_CHUNK = 500;

/**
 * Everything `summarizeSessionWork` reads, without the archived Sessions and Terminals it would drop: the visible
 * unarchived Sessions, their Terminals, and which of their creators are archived (a delegated Session's row hides under
 * an archived creator). Keep-awake evaluates this on every state change, and archived rows dominate a long-lived
 * database (about 1,600 of 2,100 Sessions in a heavy profile), so the read must cost what the live Workbench costs, not
 * what the whole history costs. Visibility matches `listVisibleSessions`.
 */
export function listWorkSummaryRows(database: CaxriDatabaseConnection): {
    archivedSessionIds: Set<string>;
    sessions: SessionRecord[];
    terminals: TerminalRecord[];
} {
    const excludedProjectIds = new Set(database.projects.listHiddenIds());
    const botProjectId = caxriBotProjectId(database);
    if (botProjectId) excludedProjectIds.add(botProjectId);
    const rows = database.db
        .select(sessionSelection)
        .from(sessions)
        .innerJoin(workbenchProjects, eq(workbenchProjects.id, effectiveWorkbenchRootProjectId))
        .where(isNull(sessions.archivedAt))
        .orderBy(asc(sessions.createdAt), asc(sessions.id))
        .all();
    const visible = rows
        .map(mapSession)
        .filter((session) => !excludedProjectIds.has(session.projectId));
    const creatorIds = [
        ...new Set(visible.flatMap(({ createdBySessionId }) => createdBySessionId ?? [])),
    ];
    const archivedSessionIds = new Set<string>();
    for (let start = 0; start < creatorIds.length; start += ID_CHUNK) {
        const chunk = creatorIds.slice(start, start + ID_CHUNK);
        const archived = database.db
            .select({ id: sessions.id, projectId: sessions.projectId })
            .from(sessions)
            .where(and(inArray(sessions.id, chunk), isNotNull(sessions.archivedAt)))
            .all();
        // A creator in a hidden Project is not in the visible list, so it never counted as archived.
        for (const { id, projectId } of archived)
            if (!excludedProjectIds.has(projectId)) archivedSessionIds.add(id);
    }
    const retiredIds = listRetiredWorkSummarySessionIds(visible, archivedSessionIds);
    const activeVisible =
        retiredIds.size === 0 ? visible : visible.filter((session) => !retiredIds.has(session.id));
    const visibleIds = activeVisible.map(({ id }) => id);
    const terminalRows: Array<typeof terminals.$inferSelect> = [];
    for (let start = 0; start < visibleIds.length; start += ID_CHUNK) {
        const chunk = visibleIds.slice(start, start + ID_CHUNK);
        terminalRows.push(
            ...database.db
                .select()
                .from(terminals)
                .where(inArray(terminals.sessionId, chunk))
                .all(),
        );
    }
    return {
        archivedSessionIds,
        sessions: activeVisible,
        // Binary order matches SQLite's default collation in `TerminalsModel.list`.
        terminals: terminalRows
            .toSorted(
                (left, right) =>
                    Number(left.sessionId > right.sessionId) -
                        Number(left.sessionId < right.sessionId) ||
                    left.orderIndex - right.orderIndex,
            )
            .map(mapTerminal),
    };
}

/**
 * Unarchived visible Sessions plus only the archived creator Session rows they directly reference, so the mobile
 * dashboard can mark `createdBySessionArchived` without scanning thousands of archived historical Sessions.
 */
function listActiveSessionsWithArchivedCreators(
    database: CaxriDatabaseConnection,
): SessionRecord[] {
    const excludedProjectIds = excludedVisibleProjectIds(database);
    const activeRows = database.db
        .select(sessionSelection)
        .from(sessions)
        .innerJoin(workbenchProjects, eq(workbenchProjects.id, effectiveWorkbenchRootProjectId))
        .where(isNull(sessions.archivedAt))
        .orderBy(asc(sessions.createdAt), asc(sessions.id))
        .all();
    const activeVisible = activeRows
        .map(mapSession)
        .filter((session) => !excludedProjectIds.has(session.projectId));
    const activeIds = new Set(activeVisible.map(({ id }) => id));
    const creatorIds = [
        ...new Set(
            activeVisible.flatMap(({ createdBySessionId }) =>
                createdBySessionId && !activeIds.has(createdBySessionId)
                    ? [createdBySessionId]
                    : [],
            ),
        ),
    ];
    const archivedCreators: SessionRecord[] = [];
    for (let start = 0; start < creatorIds.length; start += ID_CHUNK) {
        const chunk = creatorIds.slice(start, start + ID_CHUNK);
        const rows = database.db
            .select(sessionSelection)
            .from(sessions)
            .innerJoin(workbenchProjects, eq(workbenchProjects.id, effectiveWorkbenchRootProjectId))
            .where(and(inArray(sessions.id, chunk), isNotNull(sessions.archivedAt)))
            .all();
        for (const row of rows) {
            const mapped = mapSession(row);
            if (!excludedProjectIds.has(mapped.projectId)) archivedCreators.push(mapped);
        }
    }
    return [...activeVisible, ...archivedCreators];
}

/**
 * Terminals owned by unarchived visible Sessions, in `TerminalsModel.list()` order.
 */
function listActiveVisibleTerminals(database: CaxriDatabaseConnection): TerminalRecord[] {
    const excludedProjectIds = excludedVisibleProjectIds(database);
    const rows = database.db
        .select({ projectId: sessions.projectId, terminal: terminals })
        .from(terminals)
        .innerJoin(sessions, eq(sessions.id, terminals.sessionId))
        .where(isNull(sessions.archivedAt))
        .orderBy(asc(terminals.sessionId), asc(terminals.orderIndex))
        .all();
    return rows
        .filter(({ projectId }) => !excludedProjectIds.has(projectId))
        .map(({ terminal }) => mapTerminal(terminal));
}

export function createVisibleRecordQueries(database: CaxriDatabaseConnection) {
    return {
        getProject: (id: string) => getVisibleProject(database, id),
        getSession: (id: string) => getVisibleSession(database, id),
        listActiveSessionsWithArchivedCreators: () =>
            listActiveSessionsWithArchivedCreators(database),
        listActiveTerminals: () => listActiveVisibleTerminals(database),
        listTopLevelProjects: () => listVisibleTopLevelProjects(database),
    };
}
