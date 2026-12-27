import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    caxriRequest: vi.fn((): Promise<unknown> => Promise.resolve({})),
    findPaneTabId: vi.fn((): string | undefined => undefined),
    getBootstrap: vi.fn(),
    getQueryData: vi.fn(),
    query: vi.fn(() => Promise.resolve()),
    selectPaneTab: vi.fn(),
}));

vi.mock('../../../stores/selectors', () => ({ getBootstrap: mocks.getBootstrap }));
vi.mock('../../../queries/client', () => ({
    caxriQueryKey: (method: string, parameters: unknown) => [method, parameters],
    isQueryMethod: (queryKey: readonly unknown[], ...methods: string[]) =>
        methods.includes(queryKey[0] as string),
    queryClient: {
        getQueriesData: () => [],
        getQueryData: mocks.getQueryData,
        query: mocks.query,
    },
}));
vi.mock('../../workbench/pane-actions', () => ({
    findPaneTabId: mocks.findPaneTabId,
    selectPaneTab: mocks.selectPaneTab,
}));
vi.mock('../../../lib/caxri', () => ({ caxri: { request: mocks.caxriRequest } }));
vi.mock('../../../stores/toasts', () => ({
    pushToast: vi.fn(),
    tryCommand: (_label: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('../../../stores/session-command-convergence', () => ({
    registerSessionCommandConvergence: () => ({ cancel: vi.fn(), promise: Promise.resolve() }),
}));
vi.mock('../session-navigation-history', () => ({
    useSessionNavigationHistoryStore: {
        getState: () => ({ beginSelection: vi.fn(), settleSelection: vi.fn() }),
    },
}));

import { activateSessionRow, didSelectSession } from '../session-commands';

describe('activateSessionRow', () => {
    beforeEach(() => {
        mocks.caxriRequest.mockClear();
        mocks.findPaneTabId.mockReset();
        mocks.getBootstrap.mockReset();
        mocks.getQueryData.mockReset();
        mocks.query.mockClear();
        mocks.selectPaneTab.mockClear();
    });

    it('selects an unselected Session', async () => {
        mocks.getBootstrap.mockReturnValue({ selectedSessionId: 'session-2', sessions: [] });

        activateSessionRow('session-1');

        await vi.waitFor(() =>
            expect(mocks.caxriRequest).toHaveBeenCalledWith('session.select', {
                sessionId: 'session-1',
            }),
        );
        expect(mocks.selectPaneTab).not.toHaveBeenCalled();
    });

    it("brings the selected Session's Primary Agent tab forward", () => {
        mocks.getBootstrap.mockReturnValue({
            selectedSessionId: 'session-1',
            sessions: [{ id: 'session-1', primaryAgentTerminalId: 'terminal-1' }],
        });
        mocks.findPaneTabId.mockReturnValue('tab-terminal-1');

        activateSessionRow('session-1');

        expect(mocks.findPaneTabId).toHaveBeenCalledWith({
            kind: 'terminal',
            terminalId: 'terminal-1',
        });
        expect(mocks.selectPaneTab).toHaveBeenCalledWith('tab-terminal-1');
        expect(mocks.caxriRequest).not.toHaveBeenCalled();
    });

    it('leaves the Workbench alone when the selected Session has no Primary Agent tab', () => {
        mocks.getBootstrap.mockReturnValue({
            selectedSessionId: 'session-1',
            sessions: [{ id: 'session-1' }],
        });

        activateSessionRow('session-1');

        expect(mocks.selectPaneTab).not.toHaveBeenCalled();
        expect(mocks.caxriRequest).not.toHaveBeenCalled();
    });

    it('prefetches an uncached visible Chat Terminal before session.select and skips cached or PTY Sessions', async () => {
        mocks.getBootstrap.mockReturnValue({
            sessions: [
                { id: 'chat-uncached', primaryAgentTerminalId: 'term-chat-1' },
                { id: 'chat-cached', primaryAgentTerminalId: 'term-chat-2' },
                { id: 'pty-only', primaryAgentTerminalId: 'term-pty-1' },
            ],
            terminals: [
                { id: 'term-chat-1', surface: 'chat' },
                { id: 'term-chat-2', surface: 'chat' },
                { id: 'term-pty-1' },
            ],
        });
        mocks.getQueryData.mockImplementation((key: readonly unknown[]) =>
            (key[1] as { terminalId?: string }).terminalId === 'term-chat-2'
                ? { revision: 1 }
                : undefined,
        );
        mocks.caxriRequest.mockResolvedValue({ id: 'ok' });

        await didSelectSession('chat-uncached');
        expect(mocks.query).toHaveBeenCalledTimes(1);
        expect((mocks.query.mock.calls as unknown[][])[0]?.[0]).toMatchObject({
            queryKey: ['agentChat.read', { terminalId: 'term-chat-1' }],
            staleTime: Infinity,
        });
        expect(mocks.query.mock.invocationCallOrder[0]).toBeLessThan(
            mocks.caxriRequest.mock.invocationCallOrder[0],
        );

        mocks.query.mockClear();
        await didSelectSession('chat-cached');
        await didSelectSession('pty-only');
        expect(mocks.query).not.toHaveBeenCalled();
    });
});
