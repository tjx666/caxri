import type { StructuredLogger } from '@caxri/system';
import { describe, expect, it, vi } from 'vitest';

import { openCaxriLink } from '../caxri-links';
import type { SessionActivationOptions } from '../session-activation';

function harness(sessions: Array<{ archivedAt?: number; id: string }>, isServerDown = false) {
    const focusMainWindow = vi.fn(() => Promise.resolve({} as never));
    const request = vi.fn((method: string) => {
        if (method === 'app.bootstrap')
            return isServerDown
                ? Promise.reject(new Error('Server unavailable'))
                : Promise.resolve({ sessions });
        if (method === 'session.select') return Promise.resolve({});
        return Promise.reject(new Error(`Unexpected method: ${method}`));
    });
    const write = vi.fn<StructuredLogger['write']>();
    const sendEvent = vi.fn();
    return {
        focusMainWindow,
        options: {
            focusMainWindow,
            logger: { write },
            now: () => 0,
            sendEvent,
            supervisor: { request } as unknown as SessionActivationOptions['supervisor'],
        },
        request,
        sendEvent,
        loggedFields: () => write.mock.calls.map((call) => call[2]?.fields),
    };
}

describe('openCaxriLink', () => {
    it('selects the Session a link names', async () => {
        const test = harness([{ id: 'session-1' }]);

        await openCaxriLink(test.options, 'caxri://open/session/session-1');

        expect(test.request).toHaveBeenCalledWith('session.select', {
            sessionId: 'session-1',
            windowKey: 'main',
        });
        expect(test.sendEvent).not.toHaveBeenCalled();
        expect(test.loggedFields()).toEqual([
            { outcome: 'selected', durationMs: 0, sessionId: 'session-1' },
        ]);
    });

    it.each([
        ['archived', [{ id: 'session-1', archivedAt: 10 }]],
        ['missing', []],
    ] as const)('tells the Workbench a %s Session cannot open', async (reason, sessions) => {
        const test = harness([...sessions]);

        await openCaxriLink(test.options, 'caxri://open/session/session-1');

        expect(test.focusMainWindow).toHaveBeenCalled();
        expect(test.sendEvent).toHaveBeenCalledExactlyOnceWith({
            event: 'desktop.sessionLinkUnavailable',
            payload: { reason },
        });
    });

    it('only focuses Caxri for a link it does not understand, without logging the URL', async () => {
        const test = harness([]);

        await openCaxriLink(test.options, 'caxri://pair?addresses=192.0.2.1');

        expect(test.focusMainWindow).toHaveBeenCalledOnce();
        expect(test.request).not.toHaveBeenCalled();
        expect(test.loggedFields()).toEqual([{ outcome: 'unsupported', durationMs: 0 }]);
    });

    it('logs a failed activation instead of rejecting', async () => {
        const test = harness([], true);

        await expect(
            openCaxriLink(test.options, 'caxri://open/session/session-1'),
        ).resolves.toBeUndefined();

        expect(test.loggedFields()).toEqual([
            expect.objectContaining({ outcome: 'failed', sessionId: 'session-1' }),
        ]);
    });
});
