import type { BootstrapState, ServerEvent } from '@caxri/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    let listener: ((event: ServerEvent) => void) | undefined;
    return {
        emit: (event: ServerEvent) => listener?.(event),
        onEvent: vi.fn((next: (event: ServerEvent) => void) => {
            listener = next;
            return () => {
                listener = undefined;
            };
        }),
        request: vi.fn<(method?: unknown) => Promise<unknown>>(() =>
            Promise.resolve({ configurationErrors: [] }),
        ),
        reset: () => {
            listener = undefined;
        },
    };
});

vi.mock('../lib/caxri', () => ({
    caxri: { onEvent: mocks.onEvent, request: mocks.request },
}));

vi.mock(import('./notifications'), async (importOriginal) => ({
    ...(await importOriginal()),
    syncNotificationSettings: vi.fn(),
}));

import {
    forgetEnvironment,
    indexEnvironmentSnapshot,
    settleForgottenRecords,
} from '../lib/environment-routing';
import { useSessionViewStore } from './session-view';
import { dismissToast } from './toasts';
import {
    configureWorkbenchSnapshotSource,
    refreshWorkbench,
    refreshWorkbenchRecords,
    subscribeWorkbenchEvents,
    useWorkbenchStore,
} from './workbench';
import { readComposedSnapshot } from './workbench-environments';
import {
    persistedSessionPatches,
    resetSessionPatchesForTests,
    sessionPatchKey,
    sessionStateWrites,
} from './workbench-session-patches';

function eventHandlers() {
    return { onCommand: vi.fn(), onDesktopOpen: vi.fn(), onSettingsTarget: vi.fn() };
}

function makeState(sessionId: string, revision: number) {
    return {
        sessionId,
        workbenchRootProjectId: 'project-1',
        desiredSecondarySidebarViewContainerId: 'caxri.files',
        revision,
        paneLayout: {
            root: { type: 'pane' as const, id: `pane-${sessionId}`, tabs: [] },
            activePaneId: `pane-${sessionId}`,
        },
    };
}

afterEach(() => {
    mocks.request.mockClear();
    mocks.onEvent.mockClear();
    mocks.reset();
    useWorkbenchStore.setState({ bootstrap: undefined, attachEpoch: 0, isFullScreen: false });
    useSessionViewStore.setState({ documents: {}, recentDocuments: {} });
    configureWorkbenchSnapshotSource(readComposedSnapshot);
    resetSessionPatchesForTests();
    dismissToast();
});

/**
 * Targeted `app.records` `sessionStates` convergence and `refreshWorkbenchRecords` routing.
 */
describe('workbench targeted record sessionStates and refresh routing', () => {
    it('merges and drops sessionStates from app.records and preserves ordering against app.bootstrap', async () => {
        const initial = makeState('session-1', 1);
        const updated = makeState('session-1', 2);
        const staleBootstrap = {
            configurationErrors: [],
            sessions: [{ id: 'session-1' }],
            sessionStates: [initial],
            terminals: [],
        } as unknown as BootstrapState;
        useWorkbenchStore.setState({ bootstrap: staleBootstrap });
        const bootstrapRequest = Promise.withResolvers<BootstrapState>();
        const recordRequest = Promise.withResolvers<{
            sessions: Array<{ id: string }>;
            terminals: [];
            sessionStates: Array<ReturnType<typeof makeState>>;
        }>();
        mocks.request.mockImplementation((method: unknown) => {
            if (method === 'app.bootstrap') return bootstrapRequest.promise;
            if (method === 'app.records') return recordRequest.promise;
            return Promise.reject(new Error(`Unexpected method: ${String(method)}`));
        });
        const unsubscribe = subscribeWorkbenchEvents(eventHandlers());

        const staleRefresh = refreshWorkbench();
        mocks.emit({
            event: 'state.changed',
            payload: { kind: 'records', sessionIds: ['session-1'], terminalIds: [] },
        });
        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
        recordRequest.resolve({
            sessions: [{ id: 'session-1' }],
            terminals: [],
            sessionStates: [updated],
        });
        await vi.waitFor(() =>
            expect(useWorkbenchStore.getState().bootstrap?.sessionStates).toEqual([updated]),
        );
        bootstrapRequest.resolve(staleBootstrap);
        await staleRefresh;
        expect(useWorkbenchStore.getState().bootstrap?.sessionStates).toEqual([updated]);

        mocks.request.mockResolvedValueOnce({
            sessions: [],
            terminals: [],
            sessionStates: [],
        });
        await refreshWorkbenchRecords(['session-1'], []);
        expect(useWorkbenchStore.getState().bootstrap?.sessionStates).toEqual([]);
        unsubscribe();
    });

    it('lets a newer app.bootstrap supersede an older app.records sessionState', async () => {
        useWorkbenchStore.setState({
            bootstrap: {
                configurationErrors: [],
                sessions: [{ id: 'session-1' }],
                sessionStates: [makeState('session-1', 1)],
                terminals: [],
            } as unknown as BootstrapState,
        });
        const recordRequest = Promise.withResolvers<unknown>();
        const bootstrapRequest = Promise.withResolvers<BootstrapState>();
        mocks.request.mockImplementation((method: unknown) => {
            if (method === 'app.records') return recordRequest.promise;
            if (method === 'app.bootstrap') return bootstrapRequest.promise;
            return Promise.reject(new Error(`Unexpected method: ${String(method)}`));
        });
        const unsubscribe = subscribeWorkbenchEvents(eventHandlers());

        mocks.emit({
            event: 'state.changed',
            payload: { kind: 'records', sessionIds: ['session-1'], terminalIds: [] },
        });
        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
        const newerRefresh = refreshWorkbench();
        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
        bootstrapRequest.resolve({
            configurationErrors: [],
            sessions: [{ id: 'session-1' }],
            sessionStates: [makeState('session-1', 3)],
            terminals: [],
        } as unknown as BootstrapState);
        await newerRefresh;
        recordRequest.resolve({
            sessions: [{ id: 'session-1' }],
            terminals: [],
            sessionStates: [makeState('session-1', 2)],
        });
        await recordRequest.promise;
        await Promise.resolve();

        expect(useWorkbenchStore.getState().bootstrap?.sessionStates).toEqual([
            makeState('session-1', 3),
        ]);
        unsubscribe();
    });

    it('keeps unrelated persisted session patches alive across a scoped app.records read', async () => {
        const s1 = makeState('session-1', 1);
        const s2Old = makeState('session-2', 1);
        const s2New = makeState('session-2', 2);
        useWorkbenchStore.setState({
            bootstrap: {
                configurationErrors: [],
                sessions: [{ id: 'session-1' }, { id: 'session-2' }],
                sessionStates: [s1, s2New],
                terminals: [],
            } as unknown as BootstrapState,
        });
        sessionStateWrites.sent = 1;
        const bootstrapRequest = Promise.withResolvers<BootstrapState>();
        mocks.request.mockImplementation((method: unknown) => {
            if (method === 'app.bootstrap') return bootstrapRequest.promise;
            if (method === 'app.records')
                return Promise.resolve({
                    sessions: [{ id: 'session-1' }],
                    terminals: [],
                    sessionStates: [s1],
                });
            return Promise.reject(new Error(`Unexpected method: ${String(method)}`));
        });

        const staleBootstrap = refreshWorkbench();
        sessionStateWrites.sent = 2;
        persistedSessionPatches.set(sessionPatchKey(s2New), { sendStamp: 2, state: s2New });
        await refreshWorkbenchRecords(['session-1'], []);
        expect(persistedSessionPatches.has(sessionPatchKey(s2New))).toBe(true);

        bootstrapRequest.resolve({
            configurationErrors: [],
            sessions: [{ id: 'session-1' }, { id: 'session-2' }],
            sessionStates: [s1, s2Old],
            terminals: [],
        } as unknown as BootstrapState);
        await staleBootstrap;

        expect(useWorkbenchStore.getState().bootstrap?.sessionStates).toEqual([s1, s2New]);
    });

    it('fast-joins an in-flight targeted read for a new Terminal and queues a follow-up for an existing one', async () => {
        const existing = { id: 'terminal-existing', sessionId: 'session-1' };
        const created = { id: 'terminal-new', sessionId: 'session-1' };
        useWorkbenchStore.setState({
            bootstrap: {
                configurationErrors: [],
                sessions: [{ id: 'session-1' }],
                sessionStates: [],
                terminals: [existing],
            } as unknown as BootstrapState,
        });
        const firstRead = Promise.withResolvers<unknown>();
        const secondRead = Promise.withResolvers<unknown>();
        let call = 0;
        mocks.request.mockImplementation((method: unknown) => {
            if (method !== 'app.records')
                return Promise.reject(new Error(`Unexpected method: ${String(method)}`));
            call += 1;
            return call === 1 ? firstRead.promise : secondRead.promise;
        });
        const unsubscribe = subscribeWorkbenchEvents(eventHandlers());

        mocks.emit({
            event: 'state.changed',
            payload: { kind: 'records', sessionIds: ['session-1'], terminalIds: ['terminal-new'] },
        });
        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
        const joined = refreshWorkbenchRecords(['session-1'], ['terminal-new']);
        expect(mocks.request).toHaveBeenCalledTimes(1);

        firstRead.resolve({
            sessions: [{ id: 'session-1' }],
            terminals: [created],
            sessionStates: [],
        });
        await joined;
        expect(mocks.request).toHaveBeenCalledTimes(1);

        // An existing Terminal must NOT join an unrelated in-flight read; it waits for a follow-up round.
        call = 0;
        const round1 = Promise.withResolvers<unknown>();
        const round2 = Promise.withResolvers<unknown>();
        mocks.request.mockImplementation((method: unknown) => {
            if (method !== 'app.records')
                return Promise.reject(new Error(`Unexpected method: ${String(method)}`));
            call += 1;
            return call === 1 ? round1.promise : round2.promise;
        });
        const first = refreshWorkbenchRecords(['session-1'], ['terminal-existing']);
        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
        const queued = refreshWorkbenchRecords(['session-1'], ['terminal-existing']);
        round1.resolve({ sessions: [{ id: 'session-1' }], terminals: [created] });
        await first;
        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(3));
        round2.resolve({ sessions: [{ id: 'session-1' }], terminals: [] });
        await queued;
        expect(useWorkbenchStore.getState().bootstrap?.terminals).toEqual([created]);
        unsubscribe();
    });

    it('falls back to refreshWorkbench for a snapshot source that disables record reads', async () => {
        useWorkbenchStore.setState({
            bootstrap: {
                configurationErrors: [],
                sessions: [{ id: 'session-1' }],
                sessionStates: [],
                terminals: [],
            } as unknown as BootstrapState,
        });
        const customSnapshot = vi.fn(() =>
            Promise.resolve({
                configurationErrors: [],
                sessions: [{ id: 'session-1' }],
                sessionStates: [],
                terminals: [],
            } as unknown as BootstrapState),
        );
        configureWorkbenchSnapshotSource(customSnapshot, { supportsRecordReads: false });

        await refreshWorkbenchRecords(['session-1'], ['terminal-1']);

        expect(customSnapshot).toHaveBeenCalledTimes(1);
        expect(mocks.request).not.toHaveBeenCalled();
    });

    it('falls back to refreshWorkbench for a remote SSH Host Session', async () => {
        indexEnvironmentSnapshot(
            'ssh-host-1',
            {
                projects: [],
                sessions: [{ id: 'remote-session-1' }] as unknown as BootstrapState['sessions'],
                terminals: [],
                archivedTerminals: [],
            },
            0,
        );
        try {
            useWorkbenchStore.setState({
                bootstrap: {
                    configurationErrors: [],
                    sessions: [{ id: 'remote-session-1' }],
                    sessionStates: [],
                    terminals: [],
                } as unknown as BootstrapState,
            });
            mocks.request.mockResolvedValueOnce({
                configurationErrors: [],
                sessions: [{ id: 'remote-session-1' }],
                sessionStates: [],
                terminals: [],
            });

            await refreshWorkbenchRecords(['remote-session-1'], []);

            expect(mocks.request).toHaveBeenCalledTimes(1);
            expect(mocks.request).toHaveBeenCalledWith('app.bootstrap');
        } finally {
            forgetEnvironment('ssh-host-1');
            settleForgottenRecords(['remote-session-1']);
        }
    });
});
