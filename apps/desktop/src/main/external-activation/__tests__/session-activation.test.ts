import { describe, expect, it, vi } from 'vitest';

import type { SessionActivationOptions } from '../session-activation';
import { activateSession } from '../session-activation';

function harness(
    sessions: Array<{
        archivedAt?: number;
        createdByRelation?: 'consult' | 'delegated';
        createdBySessionId?: string;
        id: string;
    }>,
    ownerWindowKey?: string,
) {
    const calls: string[] = [];
    const focusMainWindow = vi.fn((windowKey?: string) => {
        calls.push(windowKey === undefined ? 'focus' : `focus:${windowKey}`);
        return Promise.resolve({} as never);
    });
    const request = vi.fn((method: string) => {
        calls.push(method);
        if (method === 'app.bootstrap') return Promise.resolve({ sessions });
        if (method === 'session.select') return Promise.resolve({ ownerWindowKey });
        return Promise.reject(new Error(`Unexpected method: ${method}`));
    });
    return {
        calls,
        options: {
            focusMainWindow,
            supervisor: { request } as unknown as SessionActivationOptions['supervisor'],
        },
        request,
    };
}

describe('activateSession', () => {
    it('focuses Caxri before selecting the exact active Session', async () => {
        const test = harness([{ id: 'session-1' }]);

        await expect(activateSession(test.options, 'session-1')).resolves.toBe('selected');

        expect(test.calls).toEqual(['focus', 'app.bootstrap', 'session.select']);
        expect(test.request).toHaveBeenLastCalledWith('session.select', {
            sessionId: 'session-1',
            windowKey: 'main',
        });
    });

    it('raises the torn-off window that owns the Session', async () => {
        const test = harness([{ id: 'session-1' }], 'window-2');

        await activateSession(test.options, 'session-1');

        expect(test.calls).toEqual(['focus', 'app.bootstrap', 'session.select', 'focus:window-2']);
    });

    it.each([
        ['missing', []],
        ['archived', [{ id: 'session-1', archivedAt: 10 }]],
    ] as const)(
        'focuses Caxri without changing selection for a %s Session',
        async (outcome, sessions) => {
            const test = harness([...sessions]);

            await expect(activateSession(test.options, 'session-1')).resolves.toBe(outcome);

            expect(test.calls).toEqual(['focus', 'app.bootstrap']);
        },
    );

    it('selects the asking Chat for a consult', async () => {
        const test = harness([
            { id: 'parent' },
            { id: 'review', createdByRelation: 'consult', createdBySessionId: 'parent' },
            { id: 'nested', createdByRelation: 'consult', createdBySessionId: 'review' },
        ]);

        await activateSession(test.options, 'nested');

        expect(test.request).toHaveBeenLastCalledWith('session.select', {
            sessionId: 'parent',
            windowKey: 'main',
        });
    });

    it.each([
        ['archived', [{ id: 'parent', archivedAt: 10 }]],
        ['deleted', []],
    ])('selects the consult itself when its creator is %s', async (_state, creators) => {
        const test = harness([
            ...creators,
            { id: 'review', createdByRelation: 'consult', createdBySessionId: 'parent' },
        ]);

        await activateSession(test.options, 'review');

        expect(test.request).toHaveBeenLastCalledWith('session.select', {
            sessionId: 'review',
            windowKey: 'main',
        });
    });

    it('selects a delegated Session itself', async () => {
        const test = harness([
            { id: 'parent' },
            { id: 'task', createdByRelation: 'delegated', createdBySessionId: 'parent' },
        ]);

        await activateSession(test.options, 'task');

        expect(test.request).toHaveBeenLastCalledWith('session.select', {
            sessionId: 'task',
            windowKey: 'main',
        });
    });
});
