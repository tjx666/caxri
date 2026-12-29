import type { BootstrapState, ServerEvent } from '@caxri/protocol';
import { createPaneLayout, openResource } from '@caxri/protocol';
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

// These minimal bootstrap fixtures exercise record convergence, not configuration projection.
vi.mock(import('./notifications'), async (importOriginal) => ({
    ...(await importOriginal()),
    syncNotificationSettings: vi.fn(),
}));

import { useSessionViewStore } from './session-view';
import { dismissToast } from './toasts';
import { refreshWorkbench, subscribeWorkbenchEvents, useWorkbenchStore } from './workbench';

function eventHandlers() {
    return { onCommand: vi.fn(), onDesktopOpen: vi.fn(), onSettingsTarget: vi.fn() };
}

afterEach(() => {
    mocks.request.mockClear();
    mocks.onEvent.mockClear();
    mocks.reset();
    useWorkbenchStore.setState({ bootstrap: undefined, attachEpoch: 0, isFullScreen: false });
    useSessionViewStore.setState({ documents: {}, recentDocuments: {} });
    dismissToast();
});

/**
 * Targeted `app.records` reads and their ordering against full `app.bootstrap` snapshots.
 */
describe('workbench targeted record reads', () => {
    it('patches a Terminal exit through app.records without requesting app.bootstrap', async () => {
        const session = { id: 'session-1' };
        const running = { id: 'terminal-1', sessionId: 'session-1', lastProcessState: 'running' };
        useWorkbenchStore.setState({
            bootstrap: {
                configurationErrors: [],
                sessions: [session],
                sessionStates: [],
                terminals: [running],
            } as unknown as BootstrapState,
        });
        mocks.request.mockImplementation((method: unknown) => {
            if (method === 'app.records')
                return Promise.resolve({
                    sessions: [session],
                    terminals: [{ ...running, lastProcessState: 'stopped' }],
                });
            return Promise.reject(new Error(`Unexpected method: ${String(method)}`));
        });
        const unsubscribe = subscribeWorkbenchEvents(eventHandlers());

        mocks.emit({
            event: 'terminal.exit',
            payload: { terminalId: 'terminal-1', exitCode: 0 },
        });
        await Promise.resolve();
        expect(mocks.request).not.toHaveBeenCalled();

        mocks.emit({
            event: 'state.changed',
            payload: { kind: 'records', sessionIds: [], terminalIds: ['terminal-1'] },
        });
        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
        expect(mocks.request).toHaveBeenCalledWith('app.records', {
            sessionIds: ['session-1'],
            terminalIds: ['terminal-1'],
            includeSessionStates: true,
        });
        expect(useWorkbenchStore.getState().bootstrap?.terminals).toEqual([
            { ...running, lastProcessState: 'stopped' },
        ]);
        unsubscribe();
    });

    it('drops a deleted Session together with its Terminal on a targeted Terminal read', async () => {
        const session = { id: 'session-1' };
        const terminal = { id: 'terminal-1', sessionId: 'session-1', kind: 'claude' };
        useWorkbenchStore.setState({
            bootstrap: {
                configurationErrors: [],
                sessions: [session],
                sessionStates: [],
                terminals: [terminal],
            } as unknown as BootstrapState,
        });
        // Session deletion removes both rows before the per-Terminal teardown event is read back.
        mocks.request.mockImplementation((method: unknown) => {
            if (method === 'app.records') return Promise.resolve({ sessions: [], terminals: [] });
            return Promise.reject(new Error(`Unexpected method: ${String(method)}`));
        });
        const unsubscribe = subscribeWorkbenchEvents(eventHandlers());

        mocks.emit({
            event: 'state.changed',
            payload: { kind: 'records', sessionIds: [], terminalIds: ['terminal-1'] },
        });
        await vi.waitFor(() =>
            expect(useWorkbenchStore.getState().bootstrap?.terminals).toEqual([]),
        );

        expect(mocks.request).toHaveBeenCalledWith('app.records', {
            sessionIds: ['session-1'],
            terminalIds: ['terminal-1'],
            includeSessionStates: true,
        });
        // No intermediate state leaves the Session without its Agent Terminal (the shell-icon flash).
        expect(useWorkbenchStore.getState().bootstrap?.sessions).toEqual([]);
        unsubscribe();
    });

    it('keeps a newer targeted Terminal state when an older bootstrap resolves last', async () => {
        const running = { id: 'terminal-1', lastProcessState: 'running' };
        const dead = { ...running, lastProcessState: 'dead' };
        const staleBootstrap = {
            configurationErrors: [],
            sessions: [],
            sessionStates: [],
            terminals: [running],
        } as unknown as BootstrapState;
        useWorkbenchStore.setState({ bootstrap: staleBootstrap });
        const bootstrapRequest = Promise.withResolvers<BootstrapState>();
        const recordRequest = Promise.withResolvers<{
            sessions: [];
            terminals: Array<typeof dead>;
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
            payload: { kind: 'records', sessionIds: [], terminalIds: ['terminal-1'] },
        });
        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
        recordRequest.resolve({ sessions: [], terminals: [dead] });
        await vi.waitFor(() =>
            expect(useWorkbenchStore.getState().bootstrap?.terminals).toEqual([dead]),
        );

        bootstrapRequest.resolve(staleBootstrap);
        await staleRefresh;

        expect(useWorkbenchStore.getState().bootstrap?.terminals).toEqual([dead]);
        unsubscribe();
    });

    it('lets a newer bootstrap supersede an older targeted Terminal read', async () => {
        const running = { id: 'terminal-1', lastProcessState: 'running' };
        const dead = { ...running, lastProcessState: 'dead' };
        const restarted = { ...running, updatedAt: 2 };
        const staleMissing = { id: 'terminal-2', lastProcessState: 'running' };
        useWorkbenchStore.setState({
            bootstrap: {
                configurationErrors: [],
                sessions: [],
                sessionStates: [],
                terminals: [running],
            } as unknown as BootstrapState,
        });
        const recordRequest = Promise.withResolvers<{
            sessions: [];
            terminals: Array<typeof dead | typeof staleMissing>;
        }>();
        const bootstrapRequest = Promise.withResolvers<BootstrapState>();
        mocks.request.mockImplementation((method: unknown) => {
            if (method === 'app.records') return recordRequest.promise;
            if (method === 'app.bootstrap') return bootstrapRequest.promise;
            return Promise.reject(new Error(`Unexpected method: ${String(method)}`));
        });
        const unsubscribe = subscribeWorkbenchEvents(eventHandlers());

        mocks.emit({
            event: 'state.changed',
            payload: {
                kind: 'records',
                sessionIds: [],
                terminalIds: ['terminal-1', 'terminal-2'],
            },
        });
        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
        const newerRefresh = refreshWorkbench();
        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
        bootstrapRequest.resolve({
            configurationErrors: [],
            sessions: [],
            sessionStates: [],
            terminals: [restarted],
        } as unknown as BootstrapState);
        await newerRefresh;
        recordRequest.resolve({ sessions: [], terminals: [dead, staleMissing] });
        await recordRequest.promise;
        await Promise.resolve();

        expect(useWorkbenchStore.getState().bootstrap?.terminals).toEqual([restarted]);
        unsubscribe();
    });

    it('keeps a targeted deletion against an older bootstrap and accepts a later recreation', async () => {
        const running = { id: 'terminal-1', lastProcessState: 'running' };
        const staleBootstrap = {
            configurationErrors: [],
            sessions: [],
            sessionStates: [],
            terminals: [running],
        } as unknown as BootstrapState;
        useWorkbenchStore.setState({ bootstrap: staleBootstrap });
        const bootstrapRequest = Promise.withResolvers<BootstrapState>();
        const recordRequest = Promise.withResolvers<{ sessions: []; terminals: [] }>();
        mocks.request.mockImplementation((method: unknown) => {
            if (method === 'app.bootstrap') return bootstrapRequest.promise;
            if (method === 'app.records') return recordRequest.promise;
            return Promise.reject(new Error(`Unexpected method: ${String(method)}`));
        });
        const unsubscribe = subscribeWorkbenchEvents(eventHandlers());

        const staleRefresh = refreshWorkbench();
        mocks.emit({
            event: 'state.changed',
            payload: { kind: 'records', sessionIds: [], terminalIds: ['terminal-1'] },
        });
        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
        recordRequest.resolve({ sessions: [], terminals: [] });
        await vi.waitFor(() =>
            expect(useWorkbenchStore.getState().bootstrap?.terminals).toEqual([]),
        );
        bootstrapRequest.resolve(staleBootstrap);
        await staleRefresh;
        expect(useWorkbenchStore.getState().bootstrap?.terminals).toEqual([]);

        const recreated = { ...running, updatedAt: 2 };
        mocks.request.mockResolvedValueOnce({
            configurationErrors: [],
            sessions: [],
            sessionStates: [],
            terminals: [recreated],
        });
        await refreshWorkbench();
        expect(useWorkbenchStore.getState().bootstrap?.terminals).toEqual([recreated]);
        unsubscribe();
    });

    it('does not advance a Terminal watermark when a targeted read fails', async () => {
        const running = { id: 'terminal-1', lastProcessState: 'running' };
        const dead = { ...running, lastProcessState: 'dead' };
        const stopped = { ...running, lastProcessState: 'stopped' };
        useWorkbenchStore.setState({
            bootstrap: {
                configurationErrors: [],
                sessions: [],
                sessionStates: [],
                terminals: [running],
            } as unknown as BootstrapState,
        });
        mocks.request.mockImplementationOnce((method: unknown) => {
            expect(method).toBe('app.records');
            return Promise.reject(new Error('targeted read failed'));
        });
        mocks.request.mockImplementationOnce((method: unknown) => {
            expect(method).toBe('app.bootstrap');
            return Promise.resolve({
                configurationErrors: [],
                sessions: [],
                sessionStates: [],
                terminals: [dead],
            });
        });
        const unsubscribe = subscribeWorkbenchEvents(eventHandlers());

        mocks.emit({
            event: 'state.changed',
            payload: { kind: 'records', sessionIds: [], terminalIds: ['terminal-1'] },
        });
        await vi.waitFor(() =>
            expect(useWorkbenchStore.getState().bootstrap?.terminals).toEqual([dead]),
        );

        mocks.request.mockResolvedValueOnce({ sessions: [], terminals: [stopped] });
        mocks.emit({
            event: 'state.changed',
            payload: { kind: 'records', sessionIds: [], terminalIds: ['terminal-1'] },
        });
        await vi.waitFor(() =>
            expect(useWorkbenchStore.getState().bootstrap?.terminals).toEqual([stopped]),
        );
        expect(mocks.request.mock.calls.map(([method]) => method)).toEqual([
            'app.records',
            'app.bootstrap',
            'app.records',
        ]);
        unsubscribe();
    });

    it('patches Agent Session and Terminal metadata through one scoped read', async () => {
        const session = { id: 'session-1', title: 'Codex' };
        const terminal = { id: 'terminal-1', sessionId: 'session-1' };
        useWorkbenchStore.setState({
            bootstrap: {
                configurationErrors: [],
                sessions: [session],
                sessionStates: [],
                terminals: [terminal],
            } as unknown as BootstrapState,
        });
        mocks.request.mockImplementation((method: unknown) => {
            if (method === 'app.records')
                return Promise.resolve({
                    sessions: [{ ...session, title: 'Scoped refresh' }],
                    terminals: [{ ...terminal, agentSessionId: 'agent-session-1' }],
                });
            return Promise.reject(new Error(`Unexpected method: ${String(method)}`));
        });
        const unsubscribe = subscribeWorkbenchEvents(eventHandlers());

        mocks.emit({
            event: 'state.changed',
            payload: {
                kind: 'records',
                sessionIds: ['session-1'],
                terminalIds: ['terminal-1'],
            },
        });

        await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
        expect(mocks.request.mock.calls[0]?.[0]).toBe('app.records');
        expect(useWorkbenchStore.getState().bootstrap).toMatchObject({
            sessions: [{ id: 'session-1', title: 'Scoped refresh' }],
            terminals: [{ id: 'terminal-1', agentSessionId: 'agent-session-1' }],
        });
        unsubscribe();
    });

    it('converges back-to-back records and selection broadcasts for a newly created Session without app.bootstrap', async () => {
        const existingSession = { id: 'session-1', projectId: 'project-1', title: 'First' };
        const createdSession = { id: 'session-2', projectId: 'project-1', title: 'New Chat' };
        const createdTerminal = { id: 'terminal-2', sessionId: 'session-2', kind: 'codex' };
        useWorkbenchStore.setState({
            bootstrap: {
                windowKey: 'window-1',
                configurationErrors: [],
                projects: [{ id: 'project-1', lastVisitedAt: 1 }],
                sessions: [existingSession],
                sessionStates: [],
                terminals: [],
                selectedProjectId: 'project-1',
                selectedSessionId: 'session-1',
                openSessionIds: ['session-1'],
                otherWindowOpenSessionIds: [],
            } as unknown as BootstrapState,
        });
        mocks.request.mockImplementation((method: unknown) => {
            if (method === 'app.records')
                return Promise.resolve({
                    sessions: [createdSession],
                    terminals: [createdTerminal],
                    sessionStates: [
                        {
                            sessionId: 'session-2',
                            revision: 0,
                            workbenchRootProjectId: 'project-1',
                            desiredSecondarySidebarViewContainerId: 'caxri.files',
                            paneLayout: createPaneLayout(),
                        },
                    ],
                });
            return Promise.reject(new Error(`Unexpected method: ${String(method)}`));
        });
        const unsubscribe = subscribeWorkbenchEvents(eventHandlers());

        mocks.emit({
            event: 'state.changed',
            payload: {
                kind: 'records',
                sessionIds: ['session-2'],
                terminalIds: ['terminal-2'],
            },
        });
        mocks.emit({
            event: 'state.changed',
            payload: {
                kind: 'selection',
                projectId: 'project-1',
                sessionId: 'session-2',
                lastVisitedAt: 500,
                windowKey: 'window-1',
                windowOpenSessions: { 'window-1': ['session-1', 'session-2'] },
            },
        });

        await vi.waitFor(() =>
            expect(useWorkbenchStore.getState().bootstrap?.selectedSessionId).toBe('session-2'),
        );
        expect(mocks.request).toHaveBeenCalledTimes(1);
        expect(mocks.request.mock.calls.every(([method]) => method === 'app.records')).toBe(true);
        expect(useWorkbenchStore.getState().bootstrap).toMatchObject({
            selectedSessionId: 'session-2',
            openSessionIds: ['session-1', 'session-2'],
            sessions: [existingSession, createdSession],
            terminals: [createdTerminal],
        });
        unsubscribe();
    });

    it('skips duplicate app.records during in-flight optimistic creation and preserves single-Terminal pane IDs on later reads', async () => {
        const { registerOptimisticCreation } =
            await import('./workbench/optimistic-session-registry');
        const optimisticPaneLayout = openResource(createPaneLayout(), {
            kind: 'terminal',
            terminalId: 'terminal-opt',
        });
        const serverPaneLayout = openResource(createPaneLayout(), {
            kind: 'terminal',
            terminalId: 'terminal-opt',
        });
        useWorkbenchStore.setState({
            bootstrap: {
                windowKey: 'window-1',
                configurationErrors: [],
                projects: [{ id: 'project-1', lastVisitedAt: 100 }],
                sessions: [{ id: 'session-opt', projectId: 'project-1', lastVisitedAt: 100 }],
                sessionStates: [
                    {
                        sessionId: 'session-opt',
                        revision: 1,
                        workbenchRootProjectId: 'project-1',
                        desiredSecondarySidebarViewContainerId: 'caxri.files',
                        paneLayout: optimisticPaneLayout,
                    },
                ],
                terminals: [
                    {
                        id: 'terminal-opt',
                        sessionId: 'session-opt',
                        lastProcessState: 'starting',
                    },
                ],
            } as unknown as BootstrapState,
        });

        const clearPending = registerOptimisticCreation('session-opt', 'terminal-opt');
        const unsubscribe = subscribeWorkbenchEvents(eventHandlers());

        mocks.emit({
            event: 'state.changed',
            payload: {
                kind: 'records',
                sessionIds: ['session-opt'],
                terminalIds: ['terminal-opt'],
            },
        });
        expect(mocks.request).not.toHaveBeenCalled();

        clearPending(true);
        mocks.request.mockResolvedValueOnce({
            sessions: [{ id: 'session-opt', projectId: 'project-1', lastVisitedAt: 200 }],
            terminals: [
                {
                    id: 'terminal-opt',
                    sessionId: 'session-opt',
                    lastProcessState: 'running',
                },
            ],
            sessionStates: [
                {
                    sessionId: 'session-opt',
                    revision: 1,
                    workbenchRootProjectId: 'project-1',
                    desiredSecondarySidebarViewContainerId: 'caxri.files',
                    paneLayout: serverPaneLayout,
                },
            ],
        });

        mocks.emit({
            event: 'state.changed',
            payload: {
                kind: 'records',
                sessionIds: [],
                terminalIds: ['terminal-opt'],
            },
        });
        await vi.waitFor(() =>
            expect(useWorkbenchStore.getState().bootstrap?.terminals[0]?.lastProcessState).toBe(
                'running',
            ),
        );
        expect(useWorkbenchStore.getState().bootstrap?.sessionStates[0]?.paneLayout).toBe(
            optimisticPaneLayout,
        );
        unsubscribe();
    });
});
