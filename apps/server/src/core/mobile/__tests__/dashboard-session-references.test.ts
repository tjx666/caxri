import { describe, expect, it } from 'vitest';

import { buildMobileSessionReferenceCandidates } from '../dashboard';

describe('buildMobileSessionReferenceCandidates', () => {
    const session = (
        id: string,
        projectId: string,
        options: { archivedAt?: number; lastVisitedAt?: number; hasAgent?: boolean } = {},
    ) => ({
        id,
        projectId,
        workbenchRootProjectId: projectId,
        title: `Fix ${id}`,
        createdAt: 1,
        lastVisitedAt: options.lastVisitedAt ?? 1,
        sessionActivityAt: 1,
        agentActivityState: 'completed' as const,
        ...(options.hasAgent !== false && { primaryAgentTerminalId: `terminal-${id}` }),
        attentionGeneration: 0,
        hasUnread: false,
        hasPendingAttention: false,
        ...(options.archivedAt !== undefined && { archivedAt: options.archivedAt }),
    });
    const terminal = (sessionId: string, kind: 'claude' | 'codex') => ({
        id: `terminal-${sessionId}`,
        sessionId,
        kind,
        title: kind,
        lastProcessState: 'running' as const,
    });
    /**
     * `projects` holds only the granted Projects, as the caller filters them; `project-3` stands for one outside the
     * grant.
     */
    const input = {
        currentSessionId: 'current',
        projects: [
            { id: 'project-1', title: 'Web' },
            { id: 'project-2', title: 'Api' },
        ],
        sessions: [
            session('current', 'project-1', { lastVisitedAt: 9 }),
            session('web', 'project-1', { lastVisitedAt: 2 }),
            session('api', 'project-2', { lastVisitedAt: 5 }),
            session('archived', 'project-2', { archivedAt: 3, lastVisitedAt: 8 }),
            session('shell', 'project-1', { hasAgent: false, lastVisitedAt: 7 }),
            session('hidden', 'project-3', { lastVisitedAt: 6 }),
        ],
        terminals: [terminal('web', 'codex'), terminal('api', 'claude')],
    };

    it('offers referenceable Sessions of every granted Project, most recently opened first, with Agent kinds', () => {
        expect(buildMobileSessionReferenceCandidates({ ...input, query: '' })).toEqual([
            { id: 'api', title: 'Fix api', projectTitle: 'Api', agentKind: 'claude' },
            { id: 'web', title: 'Fix web', projectTitle: 'Web', agentKind: 'codex' },
        ]);
    });

    it('narrows by title', () => {
        expect(
            buildMobileSessionReferenceCandidates({ ...input, query: 'web' }).map(({ id }) => id),
        ).toEqual(['web']);
    });
});
