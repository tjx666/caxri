import type { BootstrapState, ProjectRecord, SessionRecord, SessionState } from '@caxri/protocol';
import { beforeEach, describe, expect, it } from 'vitest';

import { applySelectionToSnapshot } from '../../workbench-environments';
import {
    beginOptimisticSessionSelection,
    canSelectSessionOptimistically,
    preservePendingOptimisticTimestamps,
    reconcileOptimisticSelectionSnapshot,
    resetOptimisticSessionSelectionForTests,
    rollbackOptimisticSessionSelection,
    withPendingOptimisticSelection,
} from '../index';

function project(id: string, lastVisitedAt = 100): ProjectRecord {
    return {
        id,
        rootPath: `/synthetic/${id}`,
        title: id,
        orderIndex: 0,
        createdAt: 0,
        lastVisitedAt,
    };
}

function session(
    id: string,
    projectId: string,
    overrides: Partial<SessionRecord> = {},
): SessionRecord {
    return {
        id,
        projectId,
        workbenchRootProjectId: projectId,
        title: id,
        titleMode: 'automatic',
        createdAt: 0,
        lastVisitedAt: 100,
        sessionActivityAt: 100,
        agentActivityState: 'idle',
        attentionGeneration: 0,
        acknowledgedAttentionGeneration: 0,
        resolvedAttentionGeneration: 0,
        ...overrides,
    } as SessionRecord;
}

function sessionState(sessionId: string, projectId: string): SessionState {
    return {
        sessionId,
        workbenchRootProjectId: projectId,
        revision: 1,
        desiredSecondarySidebarViewContainerId: 'caxri.files',
        paneLayout: {
            version: 1,
            root: { kind: 'leaf', id: 'pane-1', tabs: [], activeTabId: null },
            activePaneId: 'pane-1',
        },
    } as unknown as SessionState;
}

function createFixture(overrides: Partial<BootstrapState> = {}): BootstrapState {
    return {
        windowKey: 'main',
        selectedProjectId: 'p-1',
        selectedSessionId: 's-1',
        openSessionIds: ['s-1'],
        otherWindowOpenSessionIds: [],
        projects: [project('p-1', 1000), project('p-2', 900), project('p-3', 800)],
        sessions: [
            session('s-1', 'p-1', { lastVisitedAt: 1000 }),
            session('s-2', 'p-2', { lastVisitedAt: 900 }),
            session('s-3', 'p-3', { lastVisitedAt: 800 }),
        ],
        sessionStates: [
            sessionState('s-1', 'p-1'),
            sessionState('s-2', 'p-2'),
            sessionState('s-3', 'p-3'),
        ],
        terminals: [],
        ...overrides,
    } as unknown as BootstrapState;
}

describe('optimistic Session selection', () => {
    beforeEach(() => {
        resetOptimisticSessionSelectionForTests();
    });

    it('switches selectedSessionId, selectedProjectId, openSessionIds, and monotonic lastVisitedAt immediately', () => {
        const base = createFixture();
        expect(canSelectSessionOptimistically(base, 's-2')).toBe(true);

        const started = beginOptimisticSessionSelection(base, 's-2', 950);
        expect(started).toBeDefined();
        const optimistic = started!.bootstrap;

        expect(optimistic.selectedSessionId).toBe('s-2');
        expect(optimistic.selectedProjectId).toBe('p-2');
        expect(optimistic.openSessionIds).toEqual(['s-2']);
        // Even when `now` (950) is behind an existing 1000 stamp, monotonic advancement picks 1001.
        expect(optimistic.sessions.find((item) => item.id === 's-2')?.lastVisitedAt).toBe(1001);
        expect(optimistic.projects.find((item) => item.id === 'p-2')?.lastVisitedAt).toBe(1001);
        // Untouched Session and Project records keep reference identity.
        expect(optimistic.sessions[0]).toBe(base.sessions[0]);
        expect(optimistic.projects[0]).toBe(base.projects[0]);
    });

    it('preserves exact BootstrapState reference identity when the matching Server selection echo arrives', () => {
        const base = createFixture();
        const started = beginOptimisticSessionSelection(base, 's-2', 2000)!;
        const current = started.bootstrap;

        const reconciled = reconcileOptimisticSelectionSnapshot(
            current,
            (confirmedBase) =>
                applySelectionToSnapshot(confirmedBase, {
                    sessionId: 's-2',
                    projectId: 'p-2',
                    windowKey: 'main',
                    windowOpenSessions: { main: ['s-2'] },
                    lastVisitedAt: 2005,
                }),
            's-2',
        );

        expect(reconciled).toBe(current);
    });

    it('supersedes rapid A -> B -> C clicks without snapping back when B echoes first', () => {
        const base = createFixture();
        const first = beginOptimisticSessionSelection(base, 's-2', 2000)!;
        const second = beginOptimisticSessionSelection(first.bootstrap, 's-3', 2010)!;
        const current = second.bootstrap;
        expect(current.selectedSessionId).toBe('s-3');

        // Stale echo for `s-2` arrives while `s-3` is still in flight.
        const afterStaleEcho = reconcileOptimisticSelectionSnapshot(
            current,
            (confirmedBase) =>
                applySelectionToSnapshot(confirmedBase, {
                    sessionId: 's-2',
                    projectId: 'p-2',
                    windowKey: 'main',
                    windowOpenSessions: { main: ['s-2'] },
                    lastVisitedAt: 2002,
                }),
            's-2',
        );
        expect(afterStaleEcho.selectedSessionId).toBe('s-3');
        expect(afterStaleEcho.selectedProjectId).toBe('p-3');
        expect(afterStaleEcho.openSessionIds).toEqual(['s-3']);

        // Matching echo for `s-3` converges with zero extra state replacement.
        const settled = reconcileOptimisticSelectionSnapshot(
            afterStaleEcho,
            (confirmedBase) =>
                applySelectionToSnapshot(confirmedBase, {
                    sessionId: 's-3',
                    projectId: 'p-3',
                    windowKey: 'main',
                    windowOpenSessions: { main: ['s-3'] },
                    lastVisitedAt: 2015,
                }),
            's-3',
        );
        expect(settled).toBe(afterStaleEcho);
    });

    it('keeps the optimistic selection overlaid across an in-flight bootstrap read and incremental record reads', () => {
        const base = createFixture();
        const started = beginOptimisticSessionSelection(base, 's-2', 2000)!;

        // An `app.bootstrap` response captured before Server Core processed `session.select` still selects `s-1`.
        const overlaid = withPendingOptimisticSelection(base);
        expect(overlaid.selectedSessionId).toBe('s-2');
        expect(overlaid.selectedProjectId).toBe('p-2');
        expect(overlaid.openSessionIds).toEqual(['s-2']);

        // An incremental `app.records` update returns the old `lastVisitedAt` for `s-2`.
        const recordMerged = preservePendingOptimisticTimestamps({
            ...started.bootstrap,
            sessions: started.bootstrap.sessions.map((item) =>
                item.id === 's-2' ? { ...item, lastVisitedAt: 900 } : item,
            ),
        });
        expect(recordMerged.sessions.find((item) => item.id === 's-2')?.lastVisitedAt).toBe(2000);
    });

    it('rolls back cleanly on failure or multi-window redirect and ignores superseded attempts', () => {
        const base = createFixture();
        const first = beginOptimisticSessionSelection(base, 's-2', 2000)!;
        const second = beginOptimisticSessionSelection(first.bootstrap, 's-3', 2010)!;

        // Superseded attempt cannot roll back `s-3`.
        expect(rollbackOptimisticSessionSelection(second.bootstrap, first.attempt)).toBe(
            second.bootstrap,
        );

        // Latest attempt rolls back to the confirmed baseline (`s-1`).
        const restored = rollbackOptimisticSessionSelection(second.bootstrap, second.attempt);
        expect(restored.selectedSessionId).toBe('s-1');
        expect(restored.selectedProjectId).toBe('p-1');
        expect(restored.openSessionIds).toEqual(['s-1']);
        expect(restored.sessions.find((item) => item.id === 's-3')?.lastVisitedAt).toBe(800);
        expect(restored.projects.find((item) => item.id === 'p-3')?.lastVisitedAt).toBe(800);
    });

    it('rolls back cleanly on multi-window redirect and preserves confirmed baseline across other-window events', () => {
        const base = createFixture();
        const started = beginOptimisticSessionSelection(base, 's-2', 2000)!;

        // Another window selects `s-3` while `s-2` is pending in `main`: `confirmed` must remain `s-1` (not `s-2`).
        const afterOtherWindow = reconcileOptimisticSelectionSnapshot(
            started.bootstrap,
            (confirmedBase) =>
                applySelectionToSnapshot(confirmedBase, {
                    sessionId: 's-3',
                    projectId: 'p-3',
                    windowKey: 'win-1',
                    windowOpenSessions: { 'main': ['s-1'], 'win-1': ['s-3'] },
                    lastVisitedAt: 2005,
                }),
            's-3',
        );
        expect(afterOtherWindow.selectedSessionId).toBe('s-2');

        // Another window (`win-1`) actually claimed `s-2`: `reconcileOptimisticSelectionSnapshot` must not treat
        // `win-1`'s event as confirming `main`, and must drop the preview back to `s-1`.
        const redirected = reconcileOptimisticSelectionSnapshot(
            afterOtherWindow,
            (confirmedBase) =>
                applySelectionToSnapshot(confirmedBase, {
                    sessionId: 's-2',
                    projectId: 'p-2',
                    windowKey: 'win-1',
                    windowOpenSessions: { 'main': ['s-1'], 'win-1': ['s-2'] },
                    lastVisitedAt: 2010,
                }),
            's-2',
        );
        expect(redirected.selectedSessionId).toBe('s-1');
        expect(redirected.selectedProjectId).toBe('p-1');
        expect(redirected.openSessionIds).toEqual(['s-1']);
        expect(redirected.otherWindowOpenSessionIds).toEqual(['s-2']);
    });

    it('skips archived, other-window, and slimmed Sessions without loaded SessionState', () => {
        const base = createFixture({
            otherWindowOpenSessionIds: ['s-other'],
            sessions: [
                session('s-1', 'p-1'),
                session('s-archived', 'p-2', { archivedAt: 500 }),
                session('s-other', 'p-2'),
                session('s-slimmed', 'p-3'),
                session('s-2', 'p-2'),
            ],
            sessionStates: [
                sessionState('s-1', 'p-1'),
                sessionState('s-archived', 'p-2'),
                sessionState('s-other', 'p-2'),
                sessionState('s-2', 'p-2'),
            ],
        });

        expect(canSelectSessionOptimistically(base, 's-archived')).toBe(false);
        expect(canSelectSessionOptimistically(base, 's-other')).toBe(false);
        expect(canSelectSessionOptimistically(base, 's-slimmed')).toBe(false);

        const optimistic = beginOptimisticSessionSelection(base, 's-2', 2000)!;
        // Selecting a slimmed Session returns undefined while keeping `s-2` roll-backable if `s-2` was unsent or fails.
        expect(
            beginOptimisticSessionSelection(optimistic.bootstrap, 's-slimmed', 2010),
        ).toBeUndefined();
        const rolledBack = rollbackOptimisticSessionSelection(
            optimistic.bootstrap,
            optimistic.attempt,
        );
        expect(rolledBack.selectedSessionId).toBe('s-1');
    });
});
