import type { BootstrapState, PaneLayout, SessionState } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { selectSessionActivePaneId, selectSessionPaneLayout } from '../selectors';

function paneLayout(activePaneId: string): PaneLayout {
    return {
        activePaneId,
        root: {
            activeTabId: `tab-${activePaneId}`,
            id: activePaneId,
            tabs: [
                {
                    id: `tab-${activePaneId}`,
                    resource: { kind: 'terminal', terminalId: `terminal-${activePaneId}` },
                },
            ],
            type: 'pane',
        },
    };
}

function sessionState(
    sessionId: string,
    layout: PaneLayout,
    overrides: Partial<SessionState> = {},
): SessionState {
    return {
        desiredSecondarySidebarViewContainerId: 'caxri.files',
        extensionTreeViewStates: {},
        paneLayout: layout,
        revision: 1,
        sessionId,
        sourceControlViewStates: {},
        workbenchRootProjectId: `project-${sessionId}`,
        ...overrides,
    };
}

function bootstrap(sessionStates: SessionState[], selectedSessionId?: string): BootstrapState {
    return {
        projects: sessionStates.map((state) => ({ id: state.workbenchRootProjectId })),
        selectedSessionId,
        sessions: sessionStates.map((state) => ({
            id: state.sessionId,
            projectId: state.workbenchRootProjectId,
            workbenchRootProjectId: state.workbenchRootProjectId,
        })),
        sessionStates,
    } as unknown as BootstrapState;
}

describe('selectSessionPaneLayout and selectSessionActivePaneId', () => {
    it('preserves paneLayout reference and activePaneId when secondary-sidebar fields change', () => {
        const layoutA = paneLayout('pane-a');
        const layoutB = paneLayout('pane-b');
        const before = bootstrap(
            [sessionState('session-a', layoutA), sessionState('session-b', layoutB)],
            'session-a',
        );
        const afterSecondarySidebarSwitch = bootstrap(
            [
                {
                    ...before.sessionStates[0],
                    desiredSecondarySidebarViewContainerId: 'caxri.git',
                    extensionTreeViewStates: {
                        'ext.tree': {
                            expandedItemIds: ['node-1'],
                            focusedItemId: 'node-1',
                            initializedItemIds: ['node-1'],
                        },
                    },
                    revision: 2,
                    sourceControlViewStates: {
                        'caxri.sourceControl': {
                            expandedDirectories: {},
                            expandedGroups: { staged: false },
                            expandedProviders: {},
                        },
                    },
                },
                before.sessionStates[1],
            ],
            'session-a',
        );

        // Selected Session (default) semantics
        expect(selectSessionPaneLayout(afterSecondarySidebarSwitch)).toBe(
            selectSessionPaneLayout(before),
        );
        expect(selectSessionActivePaneId(afterSecondarySidebarSwitch)).toBe('pane-a');

        // Named Session semantics (for off-screen kept-alive Sessions)
        expect(selectSessionPaneLayout(afterSecondarySidebarSwitch, 'session-a')).toBe(layoutA);
        expect(selectSessionPaneLayout(afterSecondarySidebarSwitch, 'session-b')).toBe(layoutB);
        expect(selectSessionActivePaneId(afterSecondarySidebarSwitch, 'session-b')).toBe('pane-b');
    });

    it('reflects paneLayout and activePaneId changes for both selected and named Sessions', () => {
        const layoutBefore = paneLayout('pane-1');
        const layoutAfter = { ...layoutBefore, activePaneId: 'pane-2' };
        const before = bootstrap([sessionState('session-1', layoutBefore)], 'session-1');
        const after = bootstrap([sessionState('session-1', layoutAfter)], 'session-1');

        expect(selectSessionPaneLayout(before)).toBe(layoutBefore);
        expect(selectSessionPaneLayout(after)).toBe(layoutAfter);
        expect(selectSessionPaneLayout(after, 'session-1')).toBe(layoutAfter);
        expect(selectSessionActivePaneId(before)).toBe('pane-1');
        expect(selectSessionActivePaneId(after)).toBe('pane-2');
        expect(selectSessionActivePaneId(after, 'session-1')).toBe('pane-2');
    });

    it('returns undefined when bootstrap is missing or the Session is absent', () => {
        const state = bootstrap([sessionState('session-1', paneLayout('pane-1'))]);
        expect(selectSessionPaneLayout(undefined)).toBeUndefined();
        expect(selectSessionActivePaneId(undefined)).toBeUndefined();
        expect(selectSessionPaneLayout(state)).toBeUndefined();
        expect(selectSessionActivePaneId(state)).toBeUndefined();
        expect(selectSessionPaneLayout(state, 'missing')).toBeUndefined();
        expect(selectSessionActivePaneId(state, 'missing')).toBeUndefined();
    });
});
