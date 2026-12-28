import type { ProjectRecord, SessionRecord } from '@caxri/protocol';
import { DEFAULT_SESSION_TITLE } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import {
    adjacentActiveSession,
    firstActiveSession,
    firstSelectableProject,
    selectFallbackAfterDeletion,
} from '../visibility/fallback-selection';

function session(overrides: Partial<SessionRecord> = {}): SessionRecord {
    return {
        id: 'session-1',
        projectId: 'project-1',
        workbenchRootProjectId: 'project-1',
        rootPath: '/repo',
        createdAt: 0,
        lastVisitedAt: 0,
        sidebarOrder: 0,
        sessionActivityAt: 0,
        sessionActivityReason: 'created',
        agentActivityState: 'idle',
        attentionGeneration: 0,
        acknowledgedAttentionGeneration: 0,
        resolvedAttentionGeneration: 0,
        hasPendingAttention: false,
        hasUnread: false,
        title: DEFAULT_SESSION_TITLE,
        titleMode: 'automatic',
        ...overrides,
    };
}

describe('firstSelectableProject', () => {
    function project(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
        return {
            id: 'project-1',
            rootPath: '/repo',
            title: 'repo',
            orderIndex: 0,
            createdAt: 0,
            lastVisitedAt: 0,
            ...overrides,
        };
    }

    it('skips worktree Projects the PrimarySidebar never renders', () => {
        const worktree = project({ id: 'project-worktree', ownerProjectId: 'project-owner' });
        const owner = project({ id: 'project-owner' });

        expect(firstSelectableProject([worktree, owner])).toBe(owner);
    });

    it('returns nothing when every remaining Project is a hidden worktree', () => {
        expect(
            firstSelectableProject([project({ ownerProjectId: 'project-owner' })]),
        ).toBeUndefined();
    });

    it('returns the first Project when none is owned', () => {
        const first = project({ id: 'project-first' });

        expect(firstSelectableProject([first, project({ id: 'project-second' })])).toBe(first);
    });
});

describe('selectFallbackAfterDeletion', () => {
    it('prefers the projectId of the fallback Session over the given fallback Project', () => {
        const fallbackSession = session({ id: 'session-2', projectId: 'project-2' });
        expect(selectFallbackAfterDeletion(fallbackSession, 'project-1')).toEqual({
            projectId: 'project-2',
            sessionId: 'session-2',
        });
    });

    it('falls back to the given Project id when no Session candidate exists', () => {
        expect(selectFallbackAfterDeletion(undefined, 'project-1')).toEqual({
            projectId: 'project-1',
            sessionId: null,
        });
    });

    it('clears the selection entirely when nothing remains', () => {
        expect(selectFallbackAfterDeletion(undefined, null)).toEqual({
            projectId: null,
            sessionId: null,
        });
    });
});

describe('fallback selection for delegated Sessions', () => {
    it('skips nested and archived-host-retired delegated Sessions in firstActiveSession and adjacentActiveSession', () => {
        const activeHost = session({ id: 'active-host', sidebarOrder: 1 });
        const nestedChild = session({
            id: 'nested-child',
            createdBySessionId: 'active-host',
            createdByRelation: 'delegated',
            sidebarOrder: 2,
        });
        const nestedChildBeforeHost = session({
            id: 'nested-child-before-host',
            createdBySessionId: 'active-host',
            createdByRelation: 'delegated',
            sidebarOrder: 0,
        });
        const archivedHost = session({ id: 'archived-host', archivedAt: 10, sidebarOrder: 3 });
        const retiredChild = session({
            id: 'retired-child',
            createdBySessionId: 'archived-host',
            createdByRelation: 'delegated',
            sidebarOrder: 4,
        });
        const ordinary = session({ id: 'ordinary', sidebarOrder: 5 });
        const records = [activeHost, nestedChild, archivedHost, retiredChild, ordinary];

        expect(
            firstActiveSession([
                nestedChildBeforeHost,
                activeHost,
                archivedHost,
                retiredChild,
                ordinary,
            ])?.id,
        ).toBe('active-host');
        expect(firstActiveSession([archivedHost, retiredChild, ordinary])?.id).toBe('ordinary');
        expect(adjacentActiveSession(records, activeHost)?.id).toBe('ordinary');
        expect(
            firstActiveSession([
                archivedHost,
                retiredChild,
                session({
                    id: 'active-host-2',
                    archivedAt: 20,
                    sidebarOrder: 5,
                }),
            ]),
        ).toBeUndefined();
    });

    it('skips a child nested under an unarchived delegated ancestor whose own creator is missing', () => {
        const middle = session({
            id: 'middle',
            createdBySessionId: 'deleted-root',
            createdByRelation: 'delegated',
            sidebarOrder: 2,
        });
        const child = session({
            id: 'child',
            createdBySessionId: 'middle',
            createdByRelation: 'delegated',
            sidebarOrder: 1,
        });

        expect(firstActiveSession([child, middle])?.id).toBe('middle');
    });

    it('skips a multi-hop grandchild when lookupSession resolves creators across Projects', () => {
        const archivedRoot = session({ id: 'archived-root', projectId: 'other', archivedAt: 10 });
        const middle = session({
            id: 'middle',
            projectId: 'other',
            createdBySessionId: 'archived-root',
            createdByRelation: 'delegated',
        });
        const grandchild = session({
            id: 'grandchild',
            projectId: 'project-1',
            createdBySessionId: 'middle',
            createdByRelation: 'delegated',
            sidebarOrder: 1,
        });
        const ordinary = session({ id: 'ordinary', projectId: 'project-1', sidebarOrder: 0 });
        const external = new Map([
            [archivedRoot.id, archivedRoot],
            [middle.id, middle],
        ]);
        const context = { lookupSession: (id: string) => external.get(id) };

        expect(firstActiveSession([grandchild, ordinary], undefined, context)?.id).toBe('ordinary');
        expect(adjacentActiveSession([grandchild, ordinary], ordinary, context)).toBeUndefined();
    });

    it('allows pinned, taken-over, waiting-on-user, handoff, independent, and creator-missing delegated Sessions', () => {
        const archivedHost = session({ id: 'archived-host', archivedAt: 10 });
        const pinned = session({
            id: 'pinned',
            createdBySessionId: 'archived-host',
            createdByRelation: 'delegated',
            pinnedAt: 1,
            sidebarOrder: 1,
        });
        const takenOver = session({
            id: 'taken-over',
            createdBySessionId: 'archived-host',
            createdByRelation: 'delegated',
            sidebarOrder: 2,
        });
        const waiting = session({
            id: 'waiting',
            createdBySessionId: 'archived-host',
            createdByRelation: 'delegated',
            agentActivityState: 'waiting',
            sidebarOrder: 3,
        });
        const pendingQuestion = session({
            id: 'pending-question',
            createdBySessionId: 'archived-host',
            createdByRelation: 'delegated',
            hasPendingAttention: true,
            lastAttentionKind: 'waiting',
            sidebarOrder: 4,
        });
        const handoff = session({
            id: 'handoff',
            createdBySessionId: 'archived-host',
            createdByRelation: 'handoff',
            sidebarOrder: 5,
        });
        const independent = session({
            id: 'independent',
            createdBySessionId: 'archived-host',
            createdByRelation: 'independent',
            sidebarOrder: 6,
        });
        const hiddenCreatorChild = session({
            id: 'hidden-creator-child',
            createdBySessionId: 'hidden-host',
            createdByRelation: 'delegated',
            sidebarOrder: 7,
        });
        const context = {
            humanControlledSessionIds: new Set(['taken-over']),
            lookupSession: (id: string) => (id === 'archived-host' ? archivedHost : undefined),
        };

        expect(firstActiveSession([archivedHost, pinned], undefined, context)?.id).toBe('pinned');
        expect(firstActiveSession([archivedHost, takenOver], undefined, context)?.id).toBe(
            'taken-over',
        );
        expect(firstActiveSession([archivedHost, waiting], undefined, context)?.id).toBe('waiting');
        expect(firstActiveSession([archivedHost, pendingQuestion], undefined, context)?.id).toBe(
            'pending-question',
        );
        expect(firstActiveSession([archivedHost, handoff], undefined, context)?.id).toBe('handoff');
        expect(firstActiveSession([archivedHost, independent], undefined, context)?.id).toBe(
            'independent',
        );
        expect(firstActiveSession([archivedHost, hiddenCreatorChild], undefined, context)?.id).toBe(
            'hidden-creator-child',
        );
    });
});
