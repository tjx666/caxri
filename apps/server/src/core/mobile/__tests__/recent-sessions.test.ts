import { describe, expect, it } from 'vitest';

import { buildMobileRecentSessions } from '../dashboard';

describe('buildMobileRecentSessions', () => {
    it('returns active recently chatted Sessions across all granted Projects ordered by lastUserMessageAt', () => {
        const base = {
            createdAt: 1,
            lastVisitedAt: 1,
            attentionGeneration: 0,
            agentActivityState: 'idle' as const,
            hasUnread: false,
            hasPendingAttention: false,
        };
        const result = buildMobileRecentSessions({
            projects: [
                { id: 'project-1', title: 'Alpha' },
                { id: 'project-2', title: 'Beta' },
            ],
            sessions: [
                {
                    ...base,
                    id: 'beta-newest',
                    projectId: 'project-2',
                    workbenchRootProjectId: 'project-2',
                    title: 'Beta Newest',
                    sessionActivityAt: 200,
                    lastUserMessageAt: 300,
                },
                {
                    ...base,
                    id: 'alpha-older',
                    projectId: 'project-1',
                    workbenchRootProjectId: 'project-1',
                    title: 'Alpha Older',
                    sessionActivityAt: 400,
                    lastUserMessageAt: 100,
                },
                {
                    ...base,
                    id: 'unchatted',
                    projectId: 'project-1',
                    workbenchRootProjectId: 'project-1',
                    title: 'Unchatted',
                    sessionActivityAt: 500,
                },
                {
                    ...base,
                    id: 'archived',
                    projectId: 'project-1',
                    workbenchRootProjectId: 'project-1',
                    title: 'Archived',
                    archivedAt: 450,
                    sessionActivityAt: 450,
                    lastUserMessageAt: 450,
                },
                {
                    ...base,
                    id: 'ungranted',
                    projectId: 'project-other',
                    workbenchRootProjectId: 'project-other',
                    title: 'Ungranted',
                    sessionActivityAt: 600,
                    lastUserMessageAt: 600,
                },
            ],
            terminals: [],
        });

        expect(result.sessions.map((session) => session.id)).toEqual([
            'beta-newest',
            'alpha-older',
        ]);
        expect(result.sessions[0]).toMatchObject({
            projectTitle: 'Beta',
            lastUserMessageAt: 300,
        });
    });
});
