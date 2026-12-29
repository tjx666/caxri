import { sessionUsageTabPath, usageTabPath } from '@caxri/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    activateTerminal: vi.fn<(terminalId: string) => void>(),
    openEditorTab: vi.fn<(path: string) => void>(),
    openSession: vi.fn<(sessionId: string) => void>(),
    selectedSessionId: 'session-1' as string | undefined,
    terminals: [{ id: 'terminal-1', sessionId: 'session-1' }],
}));

vi.mock('../../editor/document-commands', () => ({ openEditorTab: mocks.openEditorTab }));
vi.mock('../../session/session-commands', () => ({ openSession: mocks.openSession }));
vi.mock('../../terminal/terminal-commands', () => ({ activateTerminal: mocks.activateTerminal }));
vi.mock('../../../stores/selectors', () => ({
    getBootstrap: () => ({
        selectedSessionId: mocks.selectedSessionId,
        terminals: mocks.terminals,
    }),
}));

import {
    openSessionUsagePage,
    openUsagePage,
    openUsagePageForTerminal,
    openUsageSession,
} from '../usage-page-request';

describe('openUsagePage', () => {
    beforeEach(() => {
        mocks.openEditorTab.mockClear();
    });

    it('opens the global Usage tab', () => {
        openUsagePage();

        expect(mocks.openEditorTab).toHaveBeenCalledWith(usageTabPath());
    });
});

describe('openSessionUsagePage', () => {
    beforeEach(() => {
        mocks.openEditorTab.mockClear();
    });

    it('opens the dedicated single-Session Usage tab for that Session', () => {
        openSessionUsagePage('session-1');

        expect(mocks.openEditorTab).toHaveBeenCalledWith(sessionUsageTabPath('session-1'));
    });
});

describe('openUsagePageForTerminal', () => {
    beforeEach(() => {
        mocks.openEditorTab.mockClear();
    });

    it("opens the dedicated single-Session Usage tab for the Terminal's Session", () => {
        openUsagePageForTerminal('terminal-1');

        expect(mocks.openEditorTab).toHaveBeenCalledWith(sessionUsageTabPath('session-1'));
    });

    it('falls back to the global Usage tab for an unknown Terminal', () => {
        openUsagePageForTerminal('terminal-gone');

        expect(mocks.openEditorTab).toHaveBeenCalledWith(usageTabPath());
    });
});

describe('openUsageSession', () => {
    beforeEach(() => {
        mocks.activateTerminal.mockClear();
        mocks.openSession.mockClear();
        mocks.selectedSessionId = 'session-1';
    });

    it('switches to another Session when viewing a different Session Usage page', () => {
        openUsageSession('session-2');

        expect(mocks.openSession).toHaveBeenCalledWith('session-2');
        expect(mocks.activateTerminal).not.toHaveBeenCalled();
    });

    it('activates the Session Terminal when already inside that Session', () => {
        openUsageSession('session-1');

        expect(mocks.activateTerminal).toHaveBeenCalledWith('terminal-1');
        expect(mocks.openSession).not.toHaveBeenCalled();
    });
});
