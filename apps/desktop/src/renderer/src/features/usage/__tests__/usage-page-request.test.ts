import { usageTabPath } from '@caxri/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    openEditorTab: vi.fn<(path: string) => void>(),
    terminals: [{ id: 'terminal-1', sessionId: 'session-1' }],
}));

vi.mock('../../editor/document-commands', () => ({ openEditorTab: mocks.openEditorTab }));
vi.mock('../../../stores/selectors', () => ({
    getBootstrap: () => ({ terminals: mocks.terminals }),
}));

import { ALL_AGENTS } from '../usage-filter-store';
import {
    openUsagePage,
    openUsagePageForTerminal,
    resolveUsageSessionFilters,
    usageSessionFilterOverrideForRequest,
    useUsagePageRequestStore,
} from '../usage-page-request';

describe('openUsagePage', () => {
    beforeEach(() => {
        mocks.openEditorTab.mockClear();
        useUsagePageRequestStore.setState({ pending: undefined });
    });

    it('opens the Usage tab with a pending Session filter', () => {
        openUsagePage('session-1');

        expect(useUsagePageRequestStore.getState().pending).toEqual({ sessionId: 'session-1' });
        expect(mocks.openEditorTab).toHaveBeenCalledWith(usageTabPath());
    });

    it('asks for every Session when no Session is given, replacing an untaken filter', () => {
        openUsagePage('session-1');
        openUsagePage();

        expect(useUsagePageRequestStore.getState().pending).toEqual({});
    });

    it('clears the request once the page consumes it', () => {
        openUsagePage('session-1');
        useUsagePageRequestStore.getState().consumeUsagePageRequest();

        expect(useUsagePageRequestStore.getState().pending).toBeUndefined();
    });
});

describe('openUsagePageForTerminal', () => {
    beforeEach(() => useUsagePageRequestStore.setState({ pending: undefined }));

    it("narrows the page to the Terminal's Session", () => {
        openUsagePageForTerminal('terminal-1');

        expect(useUsagePageRequestStore.getState().pending).toEqual({ sessionId: 'session-1' });
    });

    it('falls back to every Session for an unknown Terminal', () => {
        openUsagePageForTerminal('terminal-gone');

        expect(useUsagePageRequestStore.getState().pending).toEqual({});
    });
});

describe('usageSessionFilterOverrideForRequest', () => {
    it('forces all time and all Agents when narrowing to a Session', () => {
        const override = usageSessionFilterOverrideForRequest({ sessionId: 'session-1' });

        expect(override).toEqual({
            agent: ALL_AGENTS,
            range: 'all',
            sessionId: 'session-1',
        });
        expect(resolveUsageSessionFilters({ agent: 'claude', range: '7d' }, override)).toEqual({
            agent: ALL_AGENTS,
            range: 'all',
            sessionId: 'session-1',
        });
    });

    it('restores remembered Agent and range for an unfiltered open', () => {
        const override = usageSessionFilterOverrideForRequest({});

        expect(override).toEqual({ sessionId: undefined });
        expect(resolveUsageSessionFilters({ agent: 'claude', range: '7d' }, override)).toEqual({
            agent: 'claude',
            range: '7d',
            sessionId: undefined,
        });
    });

    it('falls back per field once the user manually picks a filter', () => {
        const initial = usageSessionFilterOverrideForRequest({ sessionId: 'session-1' });

        expect(
            resolveUsageSessionFilters(
                { agent: 'antigravity', range: '7d' },
                { ...initial, agent: undefined },
            ),
        ).toEqual({
            agent: 'antigravity',
            range: 'all',
            sessionId: 'session-1',
        });
        expect(
            resolveUsageSessionFilters(
                { agent: 'claude', range: '30d' },
                { ...initial, range: undefined },
            ),
        ).toEqual({
            agent: ALL_AGENTS,
            range: '30d',
            sessionId: 'session-1',
        });
    });
});
