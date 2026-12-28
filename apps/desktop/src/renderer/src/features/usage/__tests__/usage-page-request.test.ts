import { sessionUsageTabPath, usageTabPath } from '@caxri/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    openEditorTab: vi.fn<(path: string) => void>(),
    terminals: [{ id: 'terminal-1', sessionId: 'session-1' }],
}));

vi.mock('../../editor/document-commands', () => ({ openEditorTab: mocks.openEditorTab }));
vi.mock('../../../stores/selectors', () => ({
    getBootstrap: () => ({ terminals: mocks.terminals }),
}));

import {
    openSessionUsagePage,
    openUsagePage,
    openUsagePageForTerminal,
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
