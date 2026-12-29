import type {
    AgentChatDefaults,
    AgentChatSnapshot,
    BootstrapState,
    MethodResult,
    ProjectRecord,
    SessionRecord,
} from '@caxri/protocol';
import { createPaneLayout, openResource } from '@caxri/protocol';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/caxri', () => ({
    caxri: { onEvent: vi.fn(() => () => {}), request: vi.fn() },
}));

import { caxriQueryKey } from '../../queries/client';
import {
    beginOptimisticSessionSelection,
    resetOptimisticSessionSelectionForTests,
} from '../sync/optimistic-selection';
import { handleWorkbenchStateChange } from '../sync/selection-change';
import { useWorkbenchStore } from '../workbench';
import {
    applyCreatedSessionResult,
    beginOptimisticChatSessionCreation,
    pendingOptimisticSessionCreation,
    pendingOptimisticTerminalCreation,
} from './session-creation';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const EXISTING_SESSION_ID = '22222222-2222-4222-8222-222222222222';

function makeBootstrap(): BootstrapState {
    const project: ProjectRecord = {
        id: PROJECT_ID,
        rootPath: '/workspace/demo',
        title: 'demo',
        orderIndex: 0,
        createdAt: 100,
        lastVisitedAt: 100,
        chatDefaults: { codex: { permissionMode: 'fullAccess', planMode: true } },
    };
    const existingSession: SessionRecord = {
        id: EXISTING_SESSION_ID,
        projectId: PROJECT_ID,
        workbenchRootProjectId: PROJECT_ID,
        rootPath: '/workspace/demo',
        title: 'Existing',
        titleMode: 'manual',
        createdAt: 100,
        lastVisitedAt: 200,
        sidebarOrder: 0,
        sessionActivityAt: 200,
        sessionActivityReason: 'created',
        agentActivityState: 'idle',
        attentionGeneration: 0,
        acknowledgedAttentionGeneration: 0,
        resolvedAttentionGeneration: 0,
        hasPendingAttention: false,
        hasUnread: false,
    };
    return {
        windowKey: 'window-1',
        projects: [project],
        sessions: [existingSession],
        terminals: [],
        sessionStates: [
            {
                sessionId: EXISTING_SESSION_ID,
                revision: 0,
                workbenchRootProjectId: PROJECT_ID,
                desiredSecondarySidebarViewContainerId: 'caxri.files',
                paneLayout: createPaneLayout(),
            },
        ],
        selectedProjectId: PROJECT_ID,
        selectedSessionId: EXISTING_SESSION_ID,
        openSessionIds: [EXISTING_SESSION_ID],
        otherWindowOpenSessionIds: [],
        configurationErrors: [],
        settings: {} as BootstrapState['settings'],
    } as unknown as BootstrapState;
}

function seedLocalWorkbench(): QueryClient {
    const bootstrap = makeBootstrap();
    useWorkbenchStore.setState({ bootstrap });
    const client = new QueryClient();
    client.setQueryData<AgentChatDefaults>(
        caxriQueryKey('agentChat.readDefaults', { provider: 'codex' }),
        {
            provider: 'codex',
            model: 'gpt-5.4',
            effort: 'high',
            overrides: [],
            models: [{ id: 'gpt-5.4', displayName: 'GPT-5.4', efforts: ['medium', 'high'] }],
            file: '~/.codex/config.toml',
        },
    );
    return client;
}

afterEach(() => {
    resetOptimisticSessionSelectionForTests();
    useWorkbenchStore.setState({ bootstrap: undefined, attachEpoch: 0, isFullScreen: false });
});

describe('optimistic Chat Session creation', () => {
    it('synchronously mounts the Session, seeds agentChat.read, and preserves pane identity across Server settle', async () => {
        const client = seedLocalWorkbench();

        const handle = beginOptimisticChatSessionCreation(PROJECT_ID, 'codex', client);
        expect(handle).toBeDefined();
        const { sessionId, terminalId } = handle!;

        expect(pendingOptimisticSessionCreation(sessionId)).toBeInstanceOf(Promise);
        expect(pendingOptimisticTerminalCreation(terminalId)).toBeInstanceOf(Promise);

        const optimisticBootstrap = useWorkbenchStore.getState().bootstrap!;
        expect(optimisticBootstrap.selectedSessionId).toBe(sessionId);
        expect(optimisticBootstrap.openSessionIds).toEqual([sessionId]);
        const optimisticPaneLayout = optimisticBootstrap.sessionStates.find(
            (state) => state.sessionId === sessionId,
        )?.paneLayout;
        expect(optimisticPaneLayout).toBeDefined();

        const seededChat = client.getQueryData<AgentChatSnapshot>(
            caxriQueryKey('agentChat.read', { terminalId }),
        );
        expect(seededChat).toMatchObject({
            terminalId,
            revision: 0,
            status: 'starting',
            permissionMode: 'fullAccess',
            planMode: true,
            model: 'gpt-5.4',
            effort: 'high',
        });

        // Simulate a live `agentChat.patch` arriving before the `session.create` reply settles.
        client.setQueryData<AgentChatSnapshot>(caxriQueryKey('agentChat.read', { terminalId }), {
            ...seededChat!,
            revision: 2,
            status: 'ready',
        });

        const pendingPromise = pendingOptimisticTerminalCreation(terminalId)!;
        const createdSession: SessionRecord = {
            ...optimisticBootstrap.sessions.find((session) => session.id === sessionId)!,
            lastVisitedAt: 999,
        };
        const serverResult: MethodResult<'session.create'> = {
            session: createdSession,
            terminal: optimisticBootstrap.terminals.find((terminal) => terminal.id === terminalId)!,
            sessionState: {
                sessionId,
                revision: 1,
                workbenchRootProjectId: PROJECT_ID,
                desiredSecondarySidebarViewContainerId: 'caxri.files',
                paneLayout: openResource(createPaneLayout(), { kind: 'terminal', terminalId }),
            },
            chatSnapshot: {
                ...seededChat!,
                revision: 1,
                status: 'starting',
            },
            windowOpenSessions: { 'window-1': [EXISTING_SESSION_ID, sessionId] },
        };

        handle!.settle(serverResult);

        await expect(pendingPromise).resolves.toBe(true);
        expect(pendingOptimisticSessionCreation(sessionId)).toBeUndefined();
        expect(pendingOptimisticTerminalCreation(terminalId)).toBeUndefined();

        const settledBootstrap = useWorkbenchStore.getState().bootstrap!;
        expect(settledBootstrap.openSessionIds).toEqual([EXISTING_SESSION_ID, sessionId]);
        const settledState = settledBootstrap.sessionStates.find(
            (state) => state.sessionId === sessionId,
        );
        expect(settledState?.revision).toBe(1);
        expect(settledState?.paneLayout).toBe(optimisticPaneLayout);
        // Newer live patch revision (2) is not overwritten by the older RPC snapshot (1).
        expect(
            client.getQueryData<AgentChatSnapshot>(caxriQueryKey('agentChat.read', { terminalId }))
                ?.revision,
        ).toBe(2);
    });

    it('preserves user navigation if another Session was selected while creation was in flight', () => {
        const client = seedLocalWorkbench();
        const handle = beginOptimisticChatSessionCreation(PROJECT_ID, 'codex', client)!;

        // User switches back to the existing Session before `session.create` resolves.
        useWorkbenchStore.setState((current) => ({
            ...current,
            bootstrap: {
                ...current.bootstrap!,
                selectedSessionId: EXISTING_SESSION_ID,
                openSessionIds: [EXISTING_SESSION_ID],
            },
        }));

        const optimisticBootstrap = useWorkbenchStore.getState().bootstrap!;
        handle.settle({
            session: optimisticBootstrap.sessions.find(
                (session) => session.id === handle.sessionId,
            )!,
            terminal: optimisticBootstrap.terminals.find(
                (terminal) => terminal.id === handle.terminalId,
            )!,
            windowOpenSessions: { 'window-1': [handle.sessionId] },
        });

        expect(useWorkbenchStore.getState().bootstrap?.selectedSessionId).toBe(EXISTING_SESSION_ID);
    });

    it('keeps optimistic Chat creation selected when an earlier optimistic session.select echoes first', () => {
        const client = seedLocalWorkbench();
        const secondExistingId = '55555555-5555-4555-8555-555555555555';
        useWorkbenchStore.setState((current) => ({
            ...current,
            bootstrap: {
                ...current.bootstrap!,
                sessions: [
                    ...current.bootstrap!.sessions,
                    {
                        ...current.bootstrap!.sessions[0],
                        id: secondExistingId,
                        title: 'Second',
                        lastVisitedAt: 150,
                    },
                ],
                sessionStates: [
                    ...current.bootstrap!.sessionStates,
                    {
                        sessionId: secondExistingId,
                        revision: 0,
                        workbenchRootProjectId: PROJECT_ID,
                        desiredSecondarySidebarViewContainerId: 'caxri.files',
                        paneLayout: createPaneLayout(),
                    },
                ],
            },
        }));

        const optimisticSelect = beginOptimisticSessionSelection(
            useWorkbenchStore.getState().bootstrap!,
            secondExistingId,
            500,
        )!;
        useWorkbenchStore.setState({ bootstrap: optimisticSelect.bootstrap });

        const handle = beginOptimisticChatSessionCreation(PROJECT_ID, 'codex', client)!;
        expect(useWorkbenchStore.getState().bootstrap?.selectedSessionId).toBe(handle.sessionId);

        // Ordered-lane `session.select(secondExistingId)` completes ahead of `session.create(handle.sessionId)`.
        handleWorkbenchStateChange(
            {
                kind: 'selection',
                sessionId: secondExistingId,
                projectId: PROJECT_ID,
                windowKey: 'window-1',
                windowOpenSessions: { 'window-1': [secondExistingId] },
                lastVisitedAt: 505,
            },
            {
                readBootstrap: () => useWorkbenchStore.getState().bootstrap,
                updateBootstrap: (updater) =>
                    useWorkbenchStore.setState((current) =>
                        current.bootstrap ? { bootstrap: updater(current.bootstrap) } : current,
                    ),
                refreshWorkbench: () => Promise.resolve(),
                enqueueRecords: () => Promise.resolve(),
            },
        );

        expect(useWorkbenchStore.getState().bootstrap?.selectedSessionId).toBe(handle.sessionId);
        expect(useWorkbenchStore.getState().bootstrap?.openSessionIds).toEqual([handle.sessionId]);
    });

    it('rolls back optimistic records, seeded Chat cache, and selection when session.create fails', async () => {
        const client = seedLocalWorkbench();
        const handle = beginOptimisticChatSessionCreation(PROJECT_ID, 'codex', client)!;
        const pendingPromise = pendingOptimisticSessionCreation(handle.sessionId)!;

        handle.rollback();

        await expect(pendingPromise).resolves.toBe(false);
        expect(pendingOptimisticSessionCreation(handle.sessionId)).toBeUndefined();
        expect(pendingOptimisticTerminalCreation(handle.terminalId)).toBeUndefined();
        expect(
            client.getQueryData(caxriQueryKey('agentChat.read', { terminalId: handle.terminalId })),
        ).toBeUndefined();

        const restored = useWorkbenchStore.getState().bootstrap!;
        expect(restored.selectedSessionId).toBe(EXISTING_SESSION_ID);
        expect(restored.openSessionIds).toEqual([EXISTING_SESSION_ID]);
        expect(restored.sessions.map((session) => session.id)).toEqual([EXISTING_SESSION_ID]);
        expect(restored.terminals).toEqual([]);
    });

    it('applies non-optimistic Shell creation directly without app.bootstrap', () => {
        const client = seedLocalWorkbench();
        expect(beginOptimisticChatSessionCreation(PROJECT_ID, 'shell', client)).toBeUndefined();

        const shellSession: SessionRecord = {
            ...useWorkbenchStore.getState().bootstrap!.sessions[0],
            id: '33333333-3333-4333-8333-333333333333',
            title: 'Shell',
        };
        applyCreatedSessionResult(
            {
                session: shellSession,
                terminal: {
                    id: '44444444-4444-4444-8444-444444444444',
                    sessionId: shellSession.id,
                    kind: 'shell',
                    cwd: '/workspace/demo',
                    title: 'zsh',
                    orderIndex: 0,
                    lastProcessState: 'starting',
                    createdAt: 300,
                    updatedAt: 300,
                },
                windowOpenSessions: {
                    'window-1': [EXISTING_SESSION_ID, shellSession.id],
                },
            },
            { client },
        );

        const updated = useWorkbenchStore.getState().bootstrap!;
        expect(updated.selectedSessionId).toBe(shellSession.id);
        expect(updated.openSessionIds).toEqual([EXISTING_SESSION_ID, shellSession.id]);
        expect(updated.terminals.map((terminal) => terminal.id)).toEqual([
            '44444444-4444-4444-8444-444444444444',
        ]);
    });
});
