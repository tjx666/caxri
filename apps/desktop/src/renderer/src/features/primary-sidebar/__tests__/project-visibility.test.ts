import type { ProjectRecord } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import {
    reuseWorktreeProjectsMap,
    sessionWorktreeProject,
    topLevelProjects,
    worktreeProjectsBySession,
} from '../project-visibility';

function project(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
    return {
        id: 'project-owner',
        rootPath: '/repo',
        title: 'repo',
        orderIndex: 0,
        createdAt: 0,
        lastVisitedAt: 0,
        ...overrides,
    };
}

/**
 * Shared by the PrimarySidebar tree and the Command Palette's Projects group; both must agree that an auto-registered
 * worktree Project is not something the user can pick.
 */
describe('topLevelProjects', () => {
    it('hides worktree Projects registered on another Project behalf', () => {
        const owner = project();
        const worktree = project({
            id: 'project-worktree',
            rootPath: '/repo-feature',
            title: 'repo-feature',
            ownerProjectId: 'project-owner',
        });

        expect(topLevelProjects([owner, worktree])).toEqual([owner]);
    });

    it('keeps a worktree directory the user added as its own Project', () => {
        const adopted = project({
            id: 'project-adopted',
            rootPath: '/repo-feature',
            title: 'repo-feature',
        });

        expect(topLevelProjects([project(), adopted])).toHaveLength(2);
    });

    it('preserves the incoming Project order', () => {
        const first = project({ id: 'project-first' });
        const hidden = project({ id: 'project-hidden', ownerProjectId: 'project-first' });
        const last = project({ id: 'project-last' });

        expect(topLevelProjects([first, hidden, last]).map(({ id }) => id)).toEqual([
            'project-first',
            'project-last',
        ]);
    });
});

describe('sessionWorktreeProject', () => {
    const worktree = project({ id: 'project-worktree', title: 'repo-feature' });

    it('resolves the bound Project when a Session works outside its own root', () => {
        expect(
            sessionWorktreeProject(
                { projectId: 'project-owner', workbenchRootProjectId: 'project-worktree' },
                [project(), worktree],
            ),
        ).toBe(worktree);
    });

    it('marks nothing when the Session works in its own Project', () => {
        expect(
            sessionWorktreeProject(
                { projectId: 'project-owner', workbenchRootProjectId: 'project-owner' },
                [project(), worktree],
            ),
        ).toBeUndefined();
    });

    it('marks nothing when the bound Project is no longer present', () => {
        expect(
            sessionWorktreeProject(
                { projectId: 'project-owner', workbenchRootProjectId: 'project-removed' },
                [project()],
            ),
        ).toBeUndefined();
    });
});

describe('worktreeProjectsBySession', () => {
    const worktree = project({ id: 'project-worktree', title: 'repo-feature' });

    it('keys the bound Project by Session id for the Sessions working outside their own root', () => {
        const inWorktree = {
            id: 'session-a',
            projectId: 'project-owner',
            workbenchRootProjectId: 'project-worktree',
        };
        const inOwnRoot = {
            id: 'session-b',
            projectId: 'project-owner',
            workbenchRootProjectId: 'project-owner',
        };
        const dangling = {
            id: 'session-c',
            projectId: 'project-owner',
            workbenchRootProjectId: 'project-removed',
        };
        expect(
            worktreeProjectsBySession([inWorktree, inOwnRoot, dangling], [project(), worktree]),
        ).toEqual({ 'session-a': worktree });
    });

    it('reuses the previous map reference when worktree bindings are unchanged', () => {
        const owner = project();
        const projects = [owner, worktree];
        const first = worktreeProjectsBySession(
            [
                {
                    id: 'session-a',
                    projectId: 'project-owner',
                    workbenchRootProjectId: 'project-worktree',
                },
            ],
            projects,
        );
        const second = worktreeProjectsBySession(
            [
                {
                    id: 'session-a',
                    projectId: 'project-owner',
                    workbenchRootProjectId: 'project-worktree',
                },
            ],
            projects,
        );

        expect(reuseWorktreeProjectsMap(first, second)).toBe(first);
        expect(reuseWorktreeProjectsMap(first, {})).not.toBe(first);
    });

    it('preserves distinct references across unpinned, pinned, and delegated Session buckets sharing a worktree', () => {
        const owner = project();
        const projectsRender1 = [owner, worktree];
        const unpinned = [
            {
                id: 'session-unpinned',
                projectId: 'project-owner',
                workbenchRootProjectId: 'project-worktree',
            },
        ];
        const pinned = [
            {
                id: 'session-pinned',
                projectId: 'project-owner',
                workbenchRootProjectId: 'project-worktree',
            },
        ];
        const delegated = [
            {
                id: 'session-delegated',
                projectId: 'project-owner',
                workbenchRootProjectId: 'project-worktree',
            },
        ];

        const unpinned1 = worktreeProjectsBySession(unpinned, projectsRender1);
        const pinned1 = worktreeProjectsBySession(pinned, projectsRender1);
        const delegated1 = worktreeProjectsBySession(delegated, projectsRender1);

        // Next render touches `owner.lastVisitedAt` while `worktree` record identity is unchanged.
        const projectsRender2 = [project({ lastVisitedAt: 999 }), worktree];
        expect(worktreeProjectsBySession(unpinned, projectsRender2)).toBe(unpinned1);
        expect(worktreeProjectsBySession(pinned, projectsRender2)).toBe(pinned1);
        expect(worktreeProjectsBySession(delegated, projectsRender2)).toBe(delegated1);
    });
});
