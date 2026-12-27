import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ToastKind, ToastOptions } from '../../../stores/toasts';

const mocks = vi.hoisted(() => {
    const pushToast = vi.fn<(kind: ToastKind, message: string, options?: ToastOptions) => void>();
    return {
        caxriRequest: vi.fn((): Promise<unknown> => Promise.resolve([])),
        confirmBeforeEndingTurn:
            vi.fn<(terminalId: string, copy: unknown, proceed: () => void) => Promise<void>>(),
        didSelectSession: vi.fn(() => Promise.resolve(true)),
        getBootstrap: vi.fn((): unknown => undefined),
        getSelectedSession: vi.fn(),
        pushToast,
        recordClosedSession: vi.fn(),
        refreshWorkbench: vi.fn(() => Promise.resolve()),
        /**
         * Mirrors the real funnel's swallow-and-report contract rather than only forwarding `run`: an action offered
         * inside a toast must survive its own request failing, which is unobservable when the double re-throws.
         */
        tryCommand: vi.fn(
            async (
                ...[label, run]: [
                    string,
                    () => Promise<unknown>,
                    { refresh?: () => Promise<void> }?,
                ]
            ): Promise<unknown> => {
                try {
                    return await run();
                } catch (error) {
                    pushToast('error', `${label}: ${(error as Error).message}`);
                    return undefined;
                }
            },
        ),
    };
});

vi.mock('../../../lib/caxri', () => ({
    caxri: { in: () => ({ request: mocks.caxriRequest }), request: mocks.caxriRequest },
}));
vi.mock('../../../stores/dialogs', () => ({
    useDialogStore: { getState: vi.fn(() => ({ setArchivedSessionsOpen: vi.fn() })) },
}));
vi.mock('../../../stores/selectors', () => ({
    getBootstrap: mocks.getBootstrap,
    getSelectedSession: mocks.getSelectedSession,
}));
vi.mock('../../../stores/toasts', () => ({
    pushToast: mocks.pushToast,
    tryCommand: mocks.tryCommand,
}));
vi.mock('../../../stores/workbench', () => ({ refreshWorkbench: mocks.refreshWorkbench }));
vi.mock('../../closed-items/recording', () => ({
    recordClosedSession: mocks.recordClosedSession,
}));
vi.mock('../../terminal/agent-turn-guard', () => ({
    confirmBeforeEndingTurn: mocks.confirmBeforeEndingTurn,
}));
vi.mock('../session-commands', () => ({
    didSelectSession: mocks.didSelectSession,
}));

import {
    archiveSelectedSession,
    archiveSession,
    restoreAndOpenArchivedSession,
    restoreAndOpenSession,
    unarchiveSession,
    unarchiveSessions,
} from '../session-archive-commands';

describe('Session archive and restore notices', () => {
    beforeEach(() => {
        mocks.caxriRequest.mockReset();
        mocks.caxriRequest.mockResolvedValue([]);
        mocks.confirmBeforeEndingTurn.mockClear();
        mocks.didSelectSession.mockReset();
        mocks.didSelectSession.mockResolvedValue(true);
        mocks.getBootstrap.mockReset();
        mocks.getSelectedSession.mockReset();
        mocks.pushToast.mockClear();
        mocks.recordClosedSession.mockClear();
        mocks.refreshWorkbench.mockClear();
        mocks.tryCommand.mockClear();
    });

    /**
     * Archiving is reversible and the row leaving the PrimarySidebar is its feedback, so it raises no notice; Reopen
     * Closed Item takes it back.
     */
    it('archives without a notice and records the Session for Reopen Closed Item', async () => {
        mocks.caxriRequest.mockResolvedValueOnce({ id: 'session-1', title: 'api-fix' });

        archiveSession('session-1');
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.caxriRequest).toHaveBeenCalledWith('session.archive', {
            sessionId: 'session-1',
        });
        expect(mocks.tryCommand.mock.calls[0]?.[2]).toEqual({ refresh: mocks.refreshWorkbench });
        expect(mocks.recordClosedSession).toHaveBeenCalledExactlyOnceWith('session-1');
        expect(mocks.pushToast).not.toHaveBeenCalled();
    });

    /**
     * Archiving parks the Session and stops its live Agent, so a working Agent asks through the shared running-turn
     * guard first; the archive request is the guard's `proceed`, sent only once the user confirms.
     */
    it('asks before archiving a Session whose Agent is still live', async () => {
        mocks.getBootstrap.mockReturnValue({
            sessions: [{ id: 'session-1', primaryAgentTerminalId: 'agent-1' }],
            settings: {},
            terminals: [
                {
                    id: 'agent-1',
                    lastProcessState: 'running',
                    provider: 'claude',
                    sessionId: 'session-1',
                },
            ],
        });

        archiveSession('session-1');

        expect(mocks.confirmBeforeEndingTurn).toHaveBeenCalledOnce();
        const [terminalId, copy] = mocks.confirmBeforeEndingTurn.mock.calls[0] ?? [];
        expect(terminalId).toBe('agent-1');
        expect(copy).toMatchObject({ confirmLabel: 'Stop and Archive' });
        expect(mocks.caxriRequest).not.toHaveBeenCalled();

        mocks.caxriRequest.mockResolvedValueOnce({ id: 'session-1', title: 'api-fix' });
        mocks.confirmBeforeEndingTurn.mock.calls[0]?.[2]();
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.caxriRequest).toHaveBeenCalledWith('session.archive', {
            sessionId: 'session-1',
        });
    });

    it('archives a Session with no live Agent without asking', async () => {
        mocks.getBootstrap.mockReturnValue({
            sessions: [{ id: 'session-1', primaryAgentTerminalId: 'agent-1' }],
            settings: {},
            terminals: [
                {
                    id: 'agent-1',
                    lastProcessState: 'exited',
                    provider: 'claude',
                    sessionId: 'session-1',
                },
            ],
        });
        mocks.caxriRequest.mockResolvedValueOnce({ id: 'session-1', title: 'api-fix' });

        archiveSession('session-1');
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.confirmBeforeEndingTurn).not.toHaveBeenCalled();
        expect(mocks.caxriRequest).toHaveBeenCalledWith('session.archive', {
            sessionId: 'session-1',
        });
    });

    /**
     * The automatic-archive notice's Undo asks for `unchanged` rather than the default `top` an explicit restore uses:
     * it reverses one archive, so the row has to come back where it was instead of jumping over an order the user
     * arranged by dragging.
     */
    it('restores the archived Session in place when the notice Undo action is used', async () => {
        mocks.caxriRequest.mockResolvedValueOnce({ id: 'session-1', title: 'api-fix' });

        // What the notification center replays for `session.unarchive`.
        unarchiveSession('session-1', 'unchanged');
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.caxriRequest).toHaveBeenLastCalledWith('session.unarchive', {
            placement: 'unchanged',
            sessionId: 'session-1',
        });
        expect(mocks.tryCommand.mock.calls[0]?.[2]).toEqual({ refresh: mocks.refreshWorkbench });
    });

    it('reports a stale Undo as an error instead of throwing out of the notice', async () => {
        // The Session was deleted, or the window navigated away, after the notice was raised.
        mocks.caxriRequest.mockRejectedValueOnce(new Error('Session not found'));

        expect(() => unarchiveSession('session-1', 'unchanged')).not.toThrow();
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.pushToast).toHaveBeenLastCalledWith(
            'error',
            'Session restore failed: Session not found',
        );
    });

    it('stays silent when the archive request itself fails', async () => {
        mocks.caxriRequest.mockRejectedValueOnce(new Error('Server is not ready'));

        archiveSession('session-1');
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.pushToast).toHaveBeenCalledExactlyOnceWith(
            'error',
            'Session archive failed: Server is not ready',
        );
    });

    /**
     * Archiving is frequent, so even the open Session archives silently: a notice per archive filled the notification
     * center with entries nobody needed. Reopen Closed Item is the way back.
     */
    it('archives the open Session through the same path without a notice', async () => {
        mocks.getSelectedSession.mockReturnValue({ id: 'session-2' });
        mocks.getBootstrap.mockReturnValue({
            sessions: [{ id: 'session-2', title: 'docs' }],
            settings: {},
            terminals: [],
        });
        mocks.caxriRequest.mockResolvedValueOnce({ id: 'session-2', title: 'docs' });

        archiveSelectedSession();
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.caxriRequest).toHaveBeenCalledWith('session.archive', {
            sessionId: 'session-2',
        });
        expect(mocks.recordClosedSession).toHaveBeenCalledExactlyOnceWith('session-2');
        expect(mocks.pushToast).not.toHaveBeenCalled();
    });

    it('records an explicit restore as a named notice, the way an archive is recorded', async () => {
        mocks.caxriRequest.mockResolvedValueOnce({ id: 'session-1', title: 'api-fix' });

        unarchiveSession('session-1');
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.caxriRequest).toHaveBeenCalledWith('session.unarchive', {
            placement: 'top',
            sessionId: 'session-1',
        });
        expect(mocks.tryCommand.mock.calls[0]?.[2]).toEqual({ refresh: mocks.refreshWorkbench });
        expect(mocks.pushToast).toHaveBeenCalledExactlyOnceWith('info', 'Restored "api-fix"');
    });

    it('leaves the automatic-archive notice Undo silent, since that notice already named the Session', async () => {
        mocks.caxriRequest.mockResolvedValueOnce({ id: 'session-1', title: 'api-fix' });

        unarchiveSession('session-1', 'unchanged');
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.pushToast).not.toHaveBeenCalled();
    });

    it('stays silent when the restore request itself fails', async () => {
        mocks.caxriRequest.mockRejectedValueOnce(new Error('Server is not ready'));

        unarchiveSession('session-1');
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.pushToast).toHaveBeenCalledExactlyOnceWith(
            'error',
            'Session restore failed: Server is not ready',
        );
    });

    it('counts a batch restore and reports what the Server actually restored', async () => {
        mocks.caxriRequest.mockResolvedValueOnce([
            { id: 'session-1', title: 'api-fix' },
            { id: 'session-2', title: 'docs' },
        ]);

        unarchiveSessions(['session-1', 'session-2', 'session-3']);
        await mocks.tryCommand.mock.results[0]?.value;

        expect(mocks.caxriRequest).toHaveBeenCalledWith('session.unarchiveMany', {
            placement: 'top',
            sessionIds: ['session-1', 'session-2', 'session-3'],
        });
        expect(mocks.pushToast).toHaveBeenCalledExactlyOnceWith('info', 'Restored 2 Sessions');
    });

    describe('with worktree removal on archive enabled', () => {
        const plan = (removal: 'automatic' | 'confirm') => ({
            worktree: { branch: 'feat/x', rootPath: '/repo-feat-x', removal },
        });
        const requestsTo = (method: string) =>
            mocks.caxriRequest.mock.calls.filter((call: unknown[]) => call[0] === method);

        beforeEach(() => {
            mocks.getBootstrap.mockReturnValue({
                sessions: [{ id: 'session-1', title: 'api-fix' }],
                settings: { 'workbench.removeWorktreeOnArchive': true },
            });
        });

        it('archives without asking when Server Core removes the worktree on its own', async () => {
            mocks.caxriRequest
                .mockResolvedValueOnce(plan('automatic'))
                .mockResolvedValueOnce({ id: 'session-1', title: 'api-fix' });

            archiveSession('session-1');
            await vi.waitFor(() => expect(mocks.recordClosedSession).toHaveBeenCalledOnce());

            expect(requestsTo('session.confirmArchiveWorktree')).toHaveLength(0);
            expect(requestsTo('session.archive')).toEqual([
                ['session.archive', { sessionId: 'session-1' }],
            ]);
        });

        it('passes the confirmed answer for an unmerged pull request to the archive', async () => {
            mocks.caxriRequest
                .mockResolvedValueOnce(plan('confirm'))
                .mockResolvedValueOnce({ choice: 'remove' })
                .mockResolvedValueOnce({ id: 'session-1', title: 'api-fix' });

            archiveSession('session-1');
            await vi.waitFor(() => expect(mocks.recordClosedSession).toHaveBeenCalledOnce());

            expect(requestsTo('session.confirmArchiveWorktree')).toEqual([
                [
                    'session.confirmArchiveWorktree',
                    { branch: 'feat/x', rootPath: '/repo-feat-x', sessionTitle: 'api-fix' },
                ],
            ]);
            expect(requestsTo('session.archive')).toEqual([
                ['session.archive', { sessionId: 'session-1', worktree: 'remove' }],
            ]);
        });

        it('leaves the Session open when the confirmation is cancelled', async () => {
            mocks.caxriRequest
                .mockResolvedValueOnce(plan('confirm'))
                .mockResolvedValueOnce({ choice: 'cancel' });

            archiveSession('session-1');
            await vi.waitFor(() =>
                expect(requestsTo('session.confirmArchiveWorktree')).toHaveLength(1),
            );
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(requestsTo('session.archive')).toHaveLength(0);
            expect(mocks.pushToast).not.toHaveBeenCalled();
        });
    });

    describe('restoreAndOpenArchivedSession / restoreAndOpenSession', () => {
        it('restores an archived Session to the top, posts a notice, and opens it', async () => {
            mocks.getBootstrap.mockReturnValue({
                sessions: [{ id: 'session-1', title: 'api-fix', archivedAt: 1 }],
            });
            mocks.caxriRequest.mockResolvedValueOnce({ id: 'session-1', title: 'api-fix' });

            await expect(restoreAndOpenArchivedSession('session-1')).resolves.toBe(true);

            expect(mocks.caxriRequest).toHaveBeenCalledExactlyOnceWith('session.unarchive', {
                placement: 'top',
                sessionId: 'session-1',
            });
            expect(mocks.tryCommand.mock.calls[0]?.[2]).toEqual({
                refresh: mocks.refreshWorkbench,
            });
            expect(mocks.pushToast).toHaveBeenCalledExactlyOnceWith('info', 'Restored "api-fix"');
            expect(mocks.didSelectSession).toHaveBeenCalledExactlyOnceWith('session-1');
        });

        it('opens directly without unarchiving when the Session is already active', async () => {
            mocks.getBootstrap.mockReturnValue({
                sessions: [{ id: 'session-1', title: 'api-fix' }],
            });

            await expect(restoreAndOpenArchivedSession('session-1')).resolves.toBe(true);

            expect(mocks.caxriRequest).not.toHaveBeenCalled();
            expect(mocks.pushToast).not.toHaveBeenCalled();
            expect(mocks.didSelectSession).toHaveBeenCalledExactlyOnceWith('session-1');
        });

        it('does not select the Session when restoring fails', async () => {
            mocks.getBootstrap.mockReturnValue({
                sessions: [{ id: 'session-1', title: 'api-fix', archivedAt: 1 }],
            });
            mocks.caxriRequest.mockRejectedValueOnce(new Error('Server is not ready'));

            await expect(restoreAndOpenArchivedSession('session-1')).resolves.toBe(false);

            expect(mocks.pushToast).toHaveBeenCalledExactlyOnceWith(
                'error',
                'Session restore failed: Server is not ready',
            );
            expect(mocks.didSelectSession).not.toHaveBeenCalled();
        });

        it('deduplicates concurrent clicks on the same Session and releases after completion', async () => {
            mocks.getBootstrap.mockReturnValue({
                sessions: [{ id: 'session-1', title: 'api-fix', archivedAt: 1 }],
            });
            const { promise: pendingRestore, resolve: resolveRestore } =
                Promise.withResolvers<unknown>();
            mocks.caxriRequest.mockImplementationOnce(() => pendingRestore);

            restoreAndOpenSession('session-1');
            const second = restoreAndOpenArchivedSession('session-1');
            resolveRestore({ id: 'session-1', title: 'api-fix' });
            await expect(second).resolves.toBe(true);

            expect(mocks.caxriRequest).toHaveBeenCalledOnce();
            expect(mocks.pushToast).toHaveBeenCalledOnce();
            expect(mocks.didSelectSession).toHaveBeenCalledExactlyOnceWith('session-1');

            // After completion the lock clears, so a later click runs again.
            mocks.caxriRequest.mockResolvedValueOnce({ id: 'session-1', title: 'api-fix' });
            await expect(restoreAndOpenArchivedSession('session-1')).resolves.toBe(true);
            expect(mocks.caxriRequest).toHaveBeenCalledTimes(2);
        });

        it('skips selecting when the restored Session is already selected', async () => {
            mocks.getBootstrap.mockReturnValue({
                sessions: [{ id: 'session-1', title: 'api-fix', archivedAt: 1 }],
            });
            mocks.getSelectedSession.mockReturnValue({ id: 'session-1' });
            mocks.caxriRequest.mockResolvedValueOnce({ id: 'session-1', title: 'api-fix' });

            await expect(restoreAndOpenArchivedSession('session-1')).resolves.toBe(true);

            expect(mocks.caxriRequest).toHaveBeenCalledOnce();
            expect(mocks.didSelectSession).not.toHaveBeenCalled();
        });
    });
});
