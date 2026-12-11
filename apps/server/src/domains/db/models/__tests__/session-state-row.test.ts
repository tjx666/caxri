import { createPaneLayout } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { CURRENT_SESSION_STATE_VERSION } from '../../schema';
import type { SessionStateRow } from '../session-state-row';
import { parseSessionState, sessionStateParseStats } from '../session-state-row';

function row(sessionId: string, overrides: Partial<SessionStateRow> = {}): SessionStateRow {
    return {
        sessionId,
        projectId: 'project-1',
        workbenchRootProjectId: 'project-1',
        revision: 1,
        stateVersion: CURRENT_SESSION_STATE_VERSION,
        rootsJson: JSON.stringify({
            'project-1': { paneLayout: createPaneLayout({ kind: 'terminal', terminalId: 't1' }) },
        }),
        desiredSecondarySidebarViewContainerId: 'caxri.files',
        ...overrides,
    };
}

const fallback = () => createPaneLayout();

describe('parseSessionState cache', () => {
    it('answers an unchanged row without parsing it again', () => {
        const stored = row('session-cache-hit');
        parseSessionState(stored, fallback);
        const before = { ...sessionStateParseStats };

        const again = parseSessionState({ ...stored }, fallback);

        expect(sessionStateParseStats.hits).toBe(before.hits + 1);
        expect(sessionStateParseStats.misses).toBe(before.misses);
        expect(again).toMatchObject({
            isNewRoot: false,
            state: { sessionId: 'session-cache-hit' },
        });
    });

    it('gives each caller its own copy unless it asks for the shared one', () => {
        const stored = row('session-cache-copy');
        parseSessionState(stored, fallback);
        const first = parseSessionState(stored, fallback);
        if (!('state' in first)) throw new Error('expected a state');
        first.state.desiredSecondarySidebarViewContainerId = 'mutated';

        const second = parseSessionState(stored, fallback);
        const shared = parseSessionState(stored, fallback, true);
        const sharedAgain = parseSessionState(stored, fallback, true);

        expect(second).toMatchObject({
            state: { desiredSecondarySidebarViewContainerId: 'caxri.files' },
        });
        if (!('state' in shared) || !('state' in sharedAgain)) throw new Error('expected a state');
        expect(shared.state).toBe(sharedAgain.state);
        expect(Object.isFrozen(shared.state)).toBe(true);
        expect(Object.isFrozen(shared.state.paneLayout)).toBe(true);
    });

    it('re-parses when the revision or the stored document changes', () => {
        const stored = row('session-cache-change');
        parseSessionState(stored, fallback);
        const before = sessionStateParseStats.misses;

        parseSessionState({ ...stored, revision: 2 }, fallback);
        parseSessionState({ ...stored, rootsJson: `${stored.rootsJson} ` }, fallback);

        expect(sessionStateParseStats.misses).toBe(before + 2);
    });

    it('never caches a first visit, whose fallback layout mints fresh ids', () => {
        const stored = row('session-cache-first-visit', { rootsJson: '{}' });
        const fallbackLayout = vi.fn(fallback);

        const first = parseSessionState(stored, fallbackLayout);
        const second = parseSessionState(stored, fallbackLayout);

        expect(first).toMatchObject({ isNewRoot: true });
        expect(second).toMatchObject({ isNewRoot: true });
        expect(fallbackLayout).toHaveBeenCalledTimes(2);
    });

    it('does not let a cached state outlive an unreadable row', () => {
        const stored = row('session-cache-corrupt');
        parseSessionState(stored, fallback);

        expect(parseSessionState({ ...stored, rootsJson: '{' }, fallback)).toEqual({
            reason: 'invalid_json',
        });
    });
});
