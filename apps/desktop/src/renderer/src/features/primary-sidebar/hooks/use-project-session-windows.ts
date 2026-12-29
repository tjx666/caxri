import { useCallback, useMemo, useState } from 'react';

import type { ProjectRecord, SessionListWindow, SessionRecord } from '@caxri/protocol';
import { nextRevealedSessionCount, sessionListWindow } from '@caxri/protocol';

import type { MergedProject } from '../project-merge';

export interface ProjectSessionWindow extends SessionListWindow<SessionRecord> {
    /**
     * The heading's Project: the lead of a repository merged across machines.
     */
    project: ProjectRecord;
    /**
     * Every Project under the heading, `project` first; more than one when the repository lives on several machines.
     */
    members: readonly ProjectRecord[];
    /**
     * The Project's own Sessions with an ordinary row, in sidebar order. This is what its session count and its window
     * measure.
     */
    projectSessions: SessionRecord[];
    /**
     * `projectSessions` plus the nested Sessions its hosts hold, for the status counts a collapsed heading shows: a
     * running or unread child must not fold out of sight with its host. The same array as `projectSessions` when no
     * host holds any.
     */
    statusSessions: SessionRecord[];
}

interface UseProjectSessionWindowsInput {
    /**
     * The nested Sessions each group holds through its hosts (`DelegatedPlacement.hostedByGroup`).
     */
    hostedByGroup?: ReadonlyMap<string, readonly SessionRecord[]>;
    /**
     * The side bar's Project headings, in order (`mergeProjectsByRepository`).
     */
    projects: readonly MergedProject[];
    /**
     * The host of the selected Session when that Session is nested. The host's row stays inside its Project's window
     * like a selected row, so the selection is never folded away behind `Show N more`.
     */
    selectedHostSessionId?: string;
    selectedSessionId: string | undefined;
    /**
     * Every active Session already in sidebar order, across all Projects.
     */
    sidebarSessions: readonly SessionRecord[];
}

const NO_SESSIONS: SessionRecord[] = [];
const projectWindowCache = new WeakMap<ProjectRecord, ProjectSessionWindow>();

function areArraysShallowEqual<TItem>(left: readonly TItem[], right: readonly TItem[]): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (const [index, item] of left.entries()) {
        if (item !== right[index]) return false;
    }
    return true;
}

/**
 * Indexes `sidebarSessions` by `projectId` in one O(S) pass while keeping their relative sidebar order.
 */
export function groupSessionsByProjectId(
    sidebarSessions: readonly SessionRecord[],
): ReadonlyMap<string, SessionRecord[]> {
    const grouped = new Map<string, SessionRecord[]>();
    for (const session of sidebarSessions) {
        const bucket = grouped.get(session.projectId);
        if (bucket) bucket.push(session);
        else grouped.set(session.projectId, [session]);
    }
    return grouped;
}

function areProjectSessionWindowsEqual(
    previous: ProjectSessionWindow,
    next: ProjectSessionWindow,
): boolean {
    return (
        previous.project === next.project &&
        previous.hiddenCount === next.hiddenCount &&
        previous.nextRevealCount === next.nextRevealCount &&
        previous.windowCount === next.windowCount &&
        previous.showFewerIndex === next.showFewerIndex &&
        areArraysShallowEqual(previous.members, next.members) &&
        areArraysShallowEqual(previous.projectSessions, next.projectSessions) &&
        areArraysShallowEqual(previous.statusSessions, next.statusSessions) &&
        areArraysShallowEqual(previous.visibleSessions, next.visibleSessions)
    );
}

/**
 * Builds each Project heading's Session window in O(P + S) for single-machine Projects and reuses the previous
 * {@link ProjectSessionWindow} object (and its array references) for every Project unaffected by a selection change.
 */
export function buildProjectSessionWindows(input: {
    hostedByGroup?: ReadonlyMap<string, readonly SessionRecord[]>;
    previousByProjectId?: ReadonlyMap<string, ProjectSessionWindow>;
    projects: readonly MergedProject[];
    revealedCounts: Readonly<Record<string, number>>;
    selectedHostSessionId?: string;
    selectedSessionId: string | undefined;
    sessionsByProjectId: ReadonlyMap<string, SessionRecord[]>;
    sidebarSessions: readonly SessionRecord[];
}): {
    byProjectId: Map<string, ProjectSessionWindow>;
    windows: ProjectSessionWindow[];
} {
    const {
        hostedByGroup,
        previousByProjectId,
        projects,
        revealedCounts,
        selectedHostSessionId,
        selectedSessionId,
        sessionsByProjectId,
        sidebarSessions,
    } = input;
    const byProjectId = new Map<string, ProjectSessionWindow>();
    const windows = projects.map(({ lead: project, members }) => {
        let projectSessions: SessionRecord[];
        if (members.length === 1) {
            projectSessions = sessionsByProjectId.get(project.id) ?? NO_SESSIONS;
        } else {
            const memberIds = new Set(members.map((member) => member.id));
            projectSessions = [];
            for (const session of sidebarSessions) {
                if (memberIds.has(session.projectId)) projectSessions.push(session);
            }
        }
        const hosted =
            hostedByGroup && hostedByGroup.size > 0
                ? members.flatMap((member) => hostedByGroup.get(member.id) ?? [])
                : [];
        const statusSessions =
            hosted.length > 0 ? [...projectSessions, ...hosted] : projectSessions;
        const nextWindow: ProjectSessionWindow = {
            project,
            members,
            projectSessions,
            statusSessions,
            ...sessionListWindow(projectSessions, revealedCounts[project.id], selectedSessionId, {
                selectedHostSessionId,
            }),
        };
        const previous = previousByProjectId
            ? previousByProjectId.get(project.id)
            : projectWindowCache.get(project);
        const resolved =
            previous && areProjectSessionWindowsEqual(previous, nextWindow) ? previous : nextWindow;
        projectWindowCache.set(project, resolved);
        byProjectId.set(project.id, resolved);
        return resolved;
    });
    return { byProjectId, windows };
}

/**
 * Owns how many Sessions each Project currently shows. The revealed counts are deliberately kept in memory only: a
 * relaunch should start from the short list again, the same way it starts scrolled to the top.
 */
export function useProjectSessionWindows({
    hostedByGroup,
    projects,
    selectedHostSessionId,
    selectedSessionId,
    sidebarSessions,
}: UseProjectSessionWindowsInput) {
    const [revealedCounts, setRevealedCounts] = useState<Record<string, number>>({});
    const sessionsByProjectId = useMemo(
        () => groupSessionsByProjectId(sidebarSessions),
        [sidebarSessions],
    );
    const windows = useMemo(
        () =>
            buildProjectSessionWindows({
                hostedByGroup,
                projects,
                revealedCounts,
                selectedHostSessionId,
                selectedSessionId,
                sessionsByProjectId,
                sidebarSessions,
            }).windows,
        [
            hostedByGroup,
            projects,
            revealedCounts,
            selectedHostSessionId,
            selectedSessionId,
            sessionsByProjectId,
            sidebarSessions,
        ],
    );

    /**
     * Steps one Project's window forward, measured from the in-order prefix on screen rather than the stored revealed
     * count, so a window clamped to a short Session list steps from what the user can actually see.
     */
    const revealMore = useCallback((projectId: string, windowCount: number): void => {
        setRevealedCounts((current) => ({
            ...current,
            [projectId]: nextRevealedSessionCount(windowCount),
        }));
    }, []);

    /**
     * Folds one Project back to its default rows. The entry is dropped rather than zeroed so the Project is
     * indistinguishable from one never revealed; a later `Show N more` steps from the default window again.
     */
    const showFewer = useCallback((projectId: string): void => {
        setRevealedCounts((current) => {
            if (!(projectId in current)) return current;
            const rest = { ...current };
            delete rest[projectId];
            return rest;
        });
    }, []);

    return { revealMore, showFewer, windows };
}
