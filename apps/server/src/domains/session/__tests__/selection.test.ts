import type { SessionRecord } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { createPresenceEffects, WindowPresence } from '../../window-presence';
import { SessionSelectionQueue } from '../selection';
import { createSessionSelectionHandlers } from '../selection-handlers';

describe('SessionSelectionQueue', () => {
    it('commits rapid selections in invocation order even when the first validation is slow', async () => {
        const queue = new SessionSelectionQueue();
        const firstValidation = Promise.withResolvers<void>();
        const commits: string[] = [];

        const first = queue.run(async () => {
            await firstValidation.promise;
            commits.push('first');
        });
        const second = queue.run(() => {
            commits.push('second');
            return Promise.resolve();
        });

        await vi.waitFor(() => expect(commits).toEqual([]));
        firstValidation.resolve();
        await Promise.all([first, second]);

        expect(commits).toEqual(['first', 'second']);
    });

    it('continues with the next selection after an earlier validation fails', async () => {
        const queue = new SessionSelectionQueue();
        const first = queue.run(() => Promise.reject(new Error('invalid root')));
        const second = queue.run(() => Promise.resolve('selected'));

        await expect(first).rejects.toThrow('invalid root');
        await expect(second).resolves.toBe('selected');
    });
});

describe('createSessionSelectionHandlers', () => {
    function fakeSession(id: string): SessionRecord {
        return {
            id,
            projectId: 'project-1',
            workbenchRootProjectId: 'project-1',
            title: id,
            titleMode: 'automatic',
            createdAt: 0,
            lastVisitedAt: 1234,
            sessionActivityAt: 1234,
            agentActivityState: 'idle',
            attentionGeneration: 0,
            acknowledgedAttentionGeneration: 0,
            resolvedAttentionGeneration: 0,
        } as SessionRecord;
    }

    it('deduplicates suspension, restore, and agent probe calls when presence already observed the Session', async () => {
        const presence = new WindowPresence();
        const probeSessionPrimaryAgent = vi.fn();
        const observeVisibility = vi.fn();
        const restoreInterruptedTerminalsInBackground = vi.fn();
        const selectSessionWithSnapshot = vi.fn((sessionId: string) => ({
            selected: fakeSession(sessionId),
            windowOpenSessions: { main: [sessionId] },
        }));
        const getSession = vi.fn();
        const presenceEffects = createPresenceEffects({
            coordinator: { probeSessionPrimaryAgent },
            database: {
                database: {} as never,
                windowOpenSessions: { all: () => ({}) } as never,
            },
            presence,
            projectStatus: { setPolledSessions: vi.fn() },
            restoreInterruptedTerminalsInBackground,
            sendFullStateChange: vi.fn(),
            sessionViews: { recordLeave: vi.fn() },
            terminalSuspension: { observeVisibility },
            watchSessionInBackground: vi.fn(),
        });
        presence.seed('conn-1', [
            {
                windowKey: 'main',
                visible: true,
                focused: true,
                focusedAt: 10,
                viewingSessionId: 'session-a',
            },
        ]);
        observeVisibility.mockClear();
        restoreInterruptedTerminalsInBackground.mockClear();
        probeSessionPrimaryAgent.mockClear();

        const handlers = createSessionSelectionHandlers({
            agentChat: { resumeSession: vi.fn() },
            coordinator: { probeSessionPrimaryAgent },
            database: {
                getSession,
                selectSession: vi.fn(() => ({})),
                selectSessionWithSnapshot,
                windowOpenSessions: { all: () => ({}) } as never,
            },
            isSessionObservedVisible: presenceEffects.isSessionObservedVisible,
            mobileTerminalMutations: { runSessions: (_ids, task) => Promise.resolve(task()) },
            noteWindowViewing: presenceEffects.noteWindowViewing,
            restoreInterruptedTerminalsInBackground,
            send: vi.fn(),
            sendFullStateChange: vi.fn(),
            terminalSuspension: { observeVisibility },
            workbenchRoots: { validateSession: () => Promise.resolve(true) },
        });

        // Case 1: `session.select` arrives first and transitions presence via `noteWindowViewing`.
        await handlers['session.select']({ sessionId: 'session-b', windowKey: 'main' });
        expect(selectSessionWithSnapshot).toHaveBeenCalledWith('session-b', 'main');
        expect(getSession).not.toHaveBeenCalled();
        expect(observeVisibility).toHaveBeenCalledTimes(1);
        expect(restoreInterruptedTerminalsInBackground).toHaveBeenCalledTimes(1);
        expect(probeSessionPrimaryAgent).toHaveBeenCalledTimes(1);

        // Case 2: Optimistic Renderer already sent `window.reportViewing` for `session-c` before `session.select`.
        observeVisibility.mockClear();
        restoreInterruptedTerminalsInBackground.mockClear();
        probeSessionPrimaryAgent.mockClear();
        presence.noteViewing('main', 'session-c');
        expect(observeVisibility).toHaveBeenCalledTimes(1);
        expect(restoreInterruptedTerminalsInBackground).toHaveBeenCalledTimes(1);
        expect(probeSessionPrimaryAgent).toHaveBeenCalledTimes(1);

        await handlers['session.select']({ sessionId: 'session-c', windowKey: 'main' });
        expect(observeVisibility).toHaveBeenCalledTimes(1);
        expect(restoreInterruptedTerminalsInBackground).toHaveBeenCalledTimes(1);
        expect(probeSessionPrimaryAgent).toHaveBeenCalledTimes(1);

        // Case 3: CLI selection (`windowKey` omitted) for an unseen Session still runs all three once.
        observeVisibility.mockClear();
        restoreInterruptedTerminalsInBackground.mockClear();
        probeSessionPrimaryAgent.mockClear();
        await handlers['session.select']({ sessionId: 'session-cli' });
        expect(observeVisibility).toHaveBeenCalledTimes(1);
        expect(restoreInterruptedTerminalsInBackground).toHaveBeenCalledWith('session-cli');
        expect(probeSessionPrimaryAgent).toHaveBeenCalledWith('session-cli');

        presenceEffects.unsubscribe();
    });
});
