import { describe, expect, it, vi } from 'vitest';

import type { WorkbenchRetentionBootstrap } from './sync';
import { createWorkbenchRetentionSync } from './sync';

function makeBootstrap(
    overrides?: Partial<WorkbenchRetentionBootstrap>,
): WorkbenchRetentionBootstrap {
    return {
        sessions: [{ id: 's-1' }],
        sessionStates: [
            {
                sessionId: 's-1',
                paneLayout: {
                    activePaneId: 'pane-1',
                    root: {
                        type: 'pane',
                        id: 'pane-1',
                        activeTabId: 'tab-1',
                        tabs: [{ id: 'tab-1', resource: { kind: 'terminal', terminalId: 't-1' } }],
                    },
                },
            },
        ],
        terminals: [{ id: 't-1', surface: 'chat' }],
        archivedTerminals: [{ id: 't-archived', surface: 'chat' }],
        ...overrides,
    };
}

describe('createWorkbenchRetentionSync', () => {
    it('runs initial prunes and skips unchanged references on later store notifications', () => {
        const pruneKeepAliveSessions = vi.fn();
        const retainTerminalProgress = vi.fn();
        const retainAgentChatComposerState = vi.fn();
        const sync = createWorkbenchRetentionSync({
            pruneKeepAliveSessions,
            retainTerminalProgress,
            retainAgentChatComposerState,
        });

        const initial = makeBootstrap();
        const retained = new Set(['s-1']);
        sync(initial, retained);
        expect(pruneKeepAliveSessions).toHaveBeenCalledWith(new Set(['s-1']));
        expect(retainTerminalProgress).toHaveBeenCalledWith(new Set(['t-1']));
        expect(retainAgentChatComposerState).toHaveBeenCalledWith(new Set(['t-1', 't-archived']));

        pruneKeepAliveSessions.mockClear();
        retainTerminalProgress.mockClear();
        retainAgentChatComposerState.mockClear();

        // Identical slice references do zero work.
        sync({ ...initial }, retained);
        expect(pruneKeepAliveSessions).not.toHaveBeenCalled();
        expect(retainTerminalProgress).not.toHaveBeenCalled();
        expect(retainAgentChatComposerState).not.toHaveBeenCalled();

        // Changing only `retainedIds` reruns only terminal progress retention.
        sync(initial, new Set(['other']));
        expect(pruneKeepAliveSessions).not.toHaveBeenCalled();
        expect(retainTerminalProgress).toHaveBeenCalledWith(new Set());
        expect(retainAgentChatComposerState).not.toHaveBeenCalled();
    });

    it('withholds Chat composer pruning until the first bootstrap arrives', () => {
        const pruneKeepAliveSessions = vi.fn();
        const retainTerminalProgress = vi.fn();
        const retainAgentChatComposerState = vi.fn();
        const sync = createWorkbenchRetentionSync({
            pruneKeepAliveSessions,
            retainTerminalProgress,
            retainAgentChatComposerState,
        });

        sync(undefined, new Set());
        expect(pruneKeepAliveSessions).toHaveBeenCalledWith(new Set());
        expect(retainTerminalProgress).toHaveBeenCalledWith(new Set());
        expect(retainAgentChatComposerState).not.toHaveBeenCalled();
    });
});
