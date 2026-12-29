import type { BootstrapState } from '@caxri/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    caxriRequest: vi.fn((method: string): Promise<unknown> =>
        Promise.resolve(
            method === 'dialog.selectDirectory' ? null : { session: { id: 'session-1' } },
        ),
    ),
    closeCreateSessionMenu: vi.fn(),
    getBootstrap: vi.fn<() => BootstrapState | undefined>(),
    openCreateSessionMenu: vi.fn(),
    primarySidebarActivityMode: false,
    primarySidebarVisible: true,
    pushToast: vi.fn(),
    refreshWorkbench: vi.fn(() => Promise.resolve()),
    selectSelectedProject: vi.fn(),
    setPrimarySidebarVisible: vi.fn(),
    tryCommand: vi.fn(async (...[, run]: [string, () => Promise<unknown>]) => run()),
}));

vi.mock('../lib/caxri', () => ({
    caxri: { in: () => ({ request: mocks.caxriRequest }), request: mocks.caxriRequest },
}));
vi.mock('../lib/copy-file-path', () => ({ copyFilePath: vi.fn(() => Promise.resolve()) }));
vi.mock('../lib/external-link', () => ({ openExternalUrl: vi.fn(() => Promise.resolve()) }));
vi.mock('../queries/client', () => ({
    caxriQueryKey: (method: string, parameters: unknown) => [method, parameters],
    queryClient: {
        getQueriesData: vi.fn(() => []),
        getQueryData: vi.fn(),
        invalidateQueries: vi.fn(() => Promise.resolve()),
        removeQueries: vi.fn(),
        setQueryData: vi.fn(),
    },
}));
vi.mock('../stores/chrome-layout', () => ({
    isPrimarySidebarShown: (state: { primarySidebarVisible: boolean }) =>
        state.primarySidebarVisible,
    useChromeLayoutStore: {
        getState: vi.fn(() => ({
            primarySidebarActivityMode: mocks.primarySidebarActivityMode,
            primarySidebarVisible: mocks.primarySidebarVisible,
            setPrimarySidebarVisible: mocks.setPrimarySidebarVisible,
        })),
    },
}));
vi.mock('../stores/dialogs', () => ({
    clearPendingSession: vi.fn(),
    useDialogStore: {
        getState: vi.fn(() => ({
            askAgentForProject: vi.fn(),
            askAgentForRoot: vi.fn(),
            closeCreateSessionMenu: mocks.closeCreateSessionMenu,
            openCreateSessionMenu: mocks.openCreateSessionMenu,
            pendingProjectId: undefined,
            pendingRoot: undefined,
        })),
    },
}));
vi.mock('../stores/selectors', () => ({
    getBootstrap: mocks.getBootstrap,
    getSelectedSession: vi.fn(),
    selectSelectedProject: mocks.selectSelectedProject,
    selectSelectedSession: vi.fn(),
}));
vi.mock('../stores/toasts', () => ({
    pushToast: mocks.pushToast,
    tryCommand: mocks.tryCommand,
}));
vi.mock('../stores/session-command-convergence', () => ({
    registerSessionCommandConvergence: vi.fn(() => ({
        cancel: vi.fn(),
        promise: Promise.resolve(),
    })),
}));
vi.mock('../stores/workbench', () => ({
    refreshWorkbench: mocks.refreshWorkbench,
    useWorkbenchStore: { getState: () => ({ bootstrap: undefined }), setState: vi.fn() },
}));

import { useActivitySessionProjectStore } from '../features/session/activity-session-project-store';
import { useFreshChatSessionStore } from '../features/session/fresh-chat-session';
import { useLastAgentChoiceStore } from '../features/session/last-agent-choice-store';
import { sessionCommandContext } from './session-command-context';

function projectRecord(id: string) {
    return {
        id,
        title: id,
        rootPath: `/projects/${id}`,
        createdAt: 0,
        lastVisitedAt: 0,
        isHidden: false,
    };
}

describe('sessionCommandContext.create', () => {
    beforeEach(() => {
        mocks.caxriRequest.mockClear();
        mocks.closeCreateSessionMenu.mockClear();
        mocks.getBootstrap.mockReset();
        mocks.openCreateSessionMenu.mockClear();
        mocks.primarySidebarActivityMode = false;
        mocks.primarySidebarVisible = true;
        mocks.pushToast.mockClear();
        mocks.refreshWorkbench.mockClear();
        mocks.selectSelectedProject.mockReset();
        mocks.setPrimarySidebarVisible.mockClear();
        mocks.tryCommand.mockClear();
        useActivitySessionProjectStore.setState({ projectId: undefined });
        useFreshChatSessionStore.setState({ sessionIds: new Set() });
        useLastAgentChoiceStore.setState({ kind: undefined });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('repeats the last-picked Agent in Project tree mode without opening the menu or revealing the sidebar', async () => {
        useLastAgentChoiceStore.setState({ kind: 'antigravity' });
        mocks.primarySidebarVisible = false;
        mocks.selectSelectedProject.mockReturnValue(projectRecord('project-1'));
        mocks.getBootstrap.mockReturnValue({
            projects: [projectRecord('project-1')],
            settings: { 'session.defaultAgent': null, 'session.openAgentsInChat': true },
        } as unknown as BootstrapState);

        sessionCommandContext.create();
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.caxriRequest).toHaveBeenCalledWith('session.create', {
            projectId: 'project-1',
            defaultAgent: 'antigravity',
            surface: 'chat',
        });
        expect(mocks.openCreateSessionMenu).not.toHaveBeenCalled();
        expect(mocks.setPrimarySidebarVisible).not.toHaveBeenCalled();
    });

    it('prefers the configured default Agent over the last-picked Agent in Project tree mode', async () => {
        useLastAgentChoiceStore.setState({ kind: 'codex' });
        mocks.selectSelectedProject.mockReturnValue(projectRecord('project-1'));
        mocks.getBootstrap.mockReturnValue({
            projects: [projectRecord('project-1')],
            settings: { 'session.defaultAgent': 'claude', 'session.openAgentsInChat': false },
        } as unknown as BootstrapState);

        sessionCommandContext.create();
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.caxriRequest).toHaveBeenCalledWith('session.create', {
            projectId: 'project-1',
            defaultAgent: 'claude',
        });
        expect(mocks.openCreateSessionMenu).not.toHaveBeenCalled();
    });

    it('opens the heading menu and reveals a collapsed sidebar when neither default nor last pick exists', () => {
        mocks.primarySidebarVisible = false;
        mocks.selectSelectedProject.mockReturnValue(projectRecord('project-1'));
        mocks.getBootstrap.mockReturnValue({
            projects: [projectRecord('project-1')],
            settings: { 'session.defaultAgent': null },
        } as unknown as BootstrapState);

        sessionCommandContext.create();

        expect(mocks.setPrimarySidebarVisible).toHaveBeenCalledWith(true);
        expect(mocks.openCreateSessionMenu).toHaveBeenCalledWith('project-1', 'heading');
        expect(mocks.caxriRequest).not.toHaveBeenCalled();
    });

    it('falls back to Add Project in Project tree mode when no Project is selected', async () => {
        mocks.selectSelectedProject.mockReturnValue(undefined);
        mocks.getBootstrap.mockReturnValue({
            projects: [],
            settings: { 'session.defaultAgent': null },
        } as unknown as BootstrapState);

        sessionCommandContext.create();
        await vi.waitFor(() =>
            expect(mocks.caxriRequest).toHaveBeenCalledWith('dialog.selectDirectory'),
        );
    });

    it('opens a fresh Chat in the Activity row remembered Project when Agents open in Chat', async () => {
        mocks.primarySidebarActivityMode = true;
        useActivitySessionProjectStore.setState({ projectId: 'project-2' });
        useLastAgentChoiceStore.setState({ kind: 'codex' });
        mocks.selectSelectedProject.mockReturnValue(projectRecord('project-1'));
        mocks.getBootstrap.mockReturnValue({
            projects: [projectRecord('project-1'), projectRecord('project-2')],
            settings: { 'session.defaultAgent': null, 'session.openAgentsInChat': true },
        } as unknown as BootstrapState);

        sessionCommandContext.create();
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.caxriRequest).toHaveBeenCalledWith('session.create', {
            projectId: 'project-2',
            defaultAgent: 'codex',
            surface: 'chat',
        });
        expect(useFreshChatSessionStore.getState().sessionIds.has('session-1')).toBe(true);
        expect(mocks.openCreateSessionMenu).not.toHaveBeenCalled();
    });

    it('repeats the last-picked kind in the Activity remembered Project when fresh Chat does not apply', async () => {
        mocks.primarySidebarActivityMode = true;
        useActivitySessionProjectStore.setState({ projectId: 'project-2' });
        useLastAgentChoiceStore.setState({ kind: 'shell' });
        mocks.selectSelectedProject.mockReturnValue(projectRecord('project-1'));
        mocks.getBootstrap.mockReturnValue({
            projects: [projectRecord('project-1'), projectRecord('project-2')],
            settings: { 'session.defaultAgent': null, 'session.openAgentsInChat': false },
        } as unknown as BootstrapState);

        sessionCommandContext.create();
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.caxriRequest).toHaveBeenCalledWith('session.create', {
            projectId: 'project-2',
            defaultAgent: 'shell',
        });
        expect(useFreshChatSessionStore.getState().sessionIds.size).toBe(0);
        expect(mocks.openCreateSessionMenu).not.toHaveBeenCalled();
    });

    it('opens the Activity menu on the Activity row target when fresh Chat does not apply and no Agent is remembered', () => {
        mocks.primarySidebarActivityMode = true;
        useActivitySessionProjectStore.setState({ projectId: 'project-2' });
        mocks.selectSelectedProject.mockReturnValue(projectRecord('project-1'));
        mocks.getBootstrap.mockReturnValue({
            projects: [projectRecord('project-1'), projectRecord('project-2')],
            settings: { 'session.defaultAgent': null, 'session.openAgentsInChat': false },
        } as unknown as BootstrapState);

        sessionCommandContext.create();

        expect(mocks.openCreateSessionMenu).toHaveBeenCalledWith('project-2', 'activity');
        expect(mocks.caxriRequest).not.toHaveBeenCalled();
    });

    it('falls back to Add Project in Activity mode when no top-level Project exists', async () => {
        mocks.primarySidebarActivityMode = true;
        mocks.selectSelectedProject.mockReturnValue(undefined);
        mocks.getBootstrap.mockReturnValue({
            projects: [],
            settings: { 'session.defaultAgent': null, 'session.openAgentsInChat': true },
        } as unknown as BootstrapState);

        sessionCommandContext.create();
        await vi.waitFor(() =>
            expect(mocks.caxriRequest).toHaveBeenCalledWith('dialog.selectDirectory'),
        );
    });
});
