import type { ProjectRecord } from '@caxri/protocol';
import { isTopLevelProject } from '@caxri/protocol';

/**
 * The Projects a Project list renders as top-level entries, in their incoming order.
 *
 * Used by the PrimarySidebar tree and by the Command Palette's Projects group: the two surfaces where picking an
 * auto-registered worktree Project is meaningless, because it can never own a Session. Every consumer that needs the
 * authorization list (Session creation, the MRU switcher, the archived-Sessions dialog, bug reports, the Command
 * Palette's Sessions group, and the Workbench Root picker) keeps reading the full list.
 */
export function topLevelProjects(projects: readonly ProjectRecord[]): ProjectRecord[] {
    return projects.filter((project) => isTopLevelProject(project));
}

const projectIndexCache = new WeakMap<
    readonly ProjectRecord[],
    ReadonlyMap<string, ProjectRecord>
>();

function indexProjectsById(projects: readonly ProjectRecord[]): ReadonlyMap<string, ProjectRecord> {
    let index = projectIndexCache.get(projects);
    if (!index) {
        index = new Map(projects.map((project) => [project.id, project]));
        projectIndexCache.set(projects, index);
    }
    return index;
}

/**
 * The Project a Session currently works in when that differs from the Project that owns it, i.e. the Session is bound
 * to a Workbench Root other than its own. Returns `undefined` for the ordinary case and whenever the bound Project is
 * not in `projects`, so a stale binding renders no marker rather than an unlabeled one.
 */
export function sessionWorktreeProject(
    session: { projectId: string; workbenchRootProjectId: string },
    projects: readonly ProjectRecord[],
): ProjectRecord | undefined {
    if (session.workbenchRootProjectId === session.projectId) return undefined;
    return indexProjectsById(projects).get(session.workbenchRootProjectId);
}

const EMPTY_WORKTREE_PROJECTS: Record<string, ProjectRecord> = Object.freeze({});
const MAX_CACHED_WORKTREE_BUCKETS = 4;
const worktreeProjectsCache = new WeakMap<ProjectRecord, Array<Record<string, ProjectRecord>>>();

/**
 * {@link sessionWorktreeProject} for a list of Sessions, keyed by Session id and holding only the Sessions that work
 * outside their own Project. This is what replaces the hidden top-level worktree entry on a row, so `projects` must be
 * the full list, hidden worktree Projects included.
 */
export function worktreeProjectsBySession(
    sessions: ReadonlyArray<{ id: string; projectId: string; workbenchRootProjectId: string }>,
    projects: readonly ProjectRecord[],
): Record<string, ProjectRecord> {
    const byId = indexProjectsById(projects);
    const resolved: Record<string, ProjectRecord> = {};
    let firstWorktree: ProjectRecord | undefined;
    for (const session of sessions) {
        if (session.workbenchRootProjectId === session.projectId) continue;
        const worktree = byId.get(session.workbenchRootProjectId);
        if (worktree) {
            firstWorktree ??= worktree;
            resolved[session.id] = worktree;
        }
    }
    if (!firstWorktree) return EMPTY_WORKTREE_PROJECTS;
    const buckets = worktreeProjectsCache.get(firstWorktree) ?? [];
    for (const candidate of buckets) {
        const reused = reuseWorktreeProjectsMap(candidate, resolved);
        if (reused === candidate) return candidate;
    }
    const nextBuckets =
        buckets.length >= MAX_CACHED_WORKTREE_BUCKETS
            ? [...buckets.slice(1), resolved]
            : [...buckets, resolved];
    worktreeProjectsCache.set(firstWorktree, nextBuckets);
    return resolved;
}

/**
 * Reuses `previous` when every Session-to-worktree-Project entry still points at the exact same `ProjectRecord`, so a
 * Session switch that only updates an owning top-level Project's `lastVisitedAt` never invalidates `ProjectGroup`
 * props.
 */
export function reuseWorktreeProjectsMap(
    previous: Record<string, ProjectRecord> | undefined,
    next: Record<string, ProjectRecord>,
): Record<string, ProjectRecord> {
    if (!previous) return next;
    const previousKeys = Object.keys(previous);
    const nextKeys = Object.keys(next);
    if (previousKeys.length !== nextKeys.length) return next;
    for (const key of nextKeys) {
        if (previous[key] !== next[key]) return next;
    }
    return previous;
}
