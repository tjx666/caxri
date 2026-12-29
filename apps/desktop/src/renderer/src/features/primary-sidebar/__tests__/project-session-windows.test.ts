import type { ProjectRecord, SessionRecord } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import {
    buildProjectSessionWindows,
    groupSessionsByProjectId,
} from '../hooks/use-project-session-windows';
import type { MergedProject } from '../project-merge';

function project(id: string): ProjectRecord {
    return {
        id,
        rootPath: `/synthetic/${id}`,
        title: id,
        orderIndex: 0,
        createdAt: 0,
        lastVisitedAt: 0,
    };
}

function merged(id: string): MergedProject {
    const lead = project(id);
    return { id, lead, members: [lead] };
}

function session(id: string, projectId: string): SessionRecord {
    return {
        id,
        projectId,
        workbenchRootProjectId: projectId,
        title: id,
        titleMode: 'automatic',
        createdAt: 0,
        lastVisitedAt: 0,
        sessionActivityAt: 0,
        agentActivityState: 'idle',
        attentionGeneration: 0,
        acknowledgedAttentionGeneration: 0,
        resolvedAttentionGeneration: 0,
    } as SessionRecord;
}

describe('buildProjectSessionWindows', () => {
    it('groups Sessions in one pass and reuses unaffected ProjectSessionWindow references across switches', () => {
        const projects = [merged('p-1'), merged('p-2'), merged('p-3')];
        const p3Sessions = Array.from({ length: 12 }, (_, index) =>
            session(`p3-s-${index}`, 'p-3'),
        );
        const sidebarSessions = [session('p1-s-0', 'p-1'), session('p2-s-0', 'p-2'), ...p3Sessions];
        const sessionsByProjectId = groupSessionsByProjectId(sidebarSessions);

        const first = buildProjectSessionWindows({
            projects,
            revealedCounts: {},
            selectedSessionId: 'p1-s-0',
            sessionsByProjectId,
            sidebarSessions,
        });
        const second = buildProjectSessionWindows({
            previousByProjectId: first.byProjectId,
            projects,
            revealedCounts: {},
            selectedSessionId: 'p2-s-0',
            sessionsByProjectId,
            sidebarSessions,
        });

        // Neither `p-1` nor `p-2` nor `p-3` changed its visible window slice when switching between top rows.
        expect(second.windows[0]).toBe(first.windows[0]);
        expect(second.windows[1]).toBe(first.windows[1]);
        expect(second.windows[2]).toBe(first.windows[2]);

        // Selecting a deep folded row in `p-3` expands `p-3`'s visible window while still reusing `p-1` and `p-2`.
        const third = buildProjectSessionWindows({
            previousByProjectId: second.byProjectId,
            projects,
            revealedCounts: {},
            selectedSessionId: 'p3-s-11',
            sessionsByProjectId,
            sidebarSessions,
        });
        expect(third.windows[0]).toBe(second.windows[0]);
        expect(third.windows[1]).toBe(second.windows[1]);
        expect(third.windows[2]).not.toBe(second.windows[2]);
        expect(third.windows[2].visibleSessions.map((item) => item.id)).toContain('p3-s-11');
    });
});
