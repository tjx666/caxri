import { beforeEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => ({
    Notification: class {},
}));
vi.mock('electron', () => electronMock);
vi.mock(import('../agent-notifications'), async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        createAgentNotificationCoordinator: vi.fn(actual.createAgentNotificationCoordinator),
    };
});

import type { DesktopServerConnection } from '../../connection/server-connection';
import { createDesktopAgentNotifications } from '../agent-notification-runtime';
import { createAgentNotificationCoordinator } from '../agent-notifications';

function harness(
    sessions: Array<{
        archivedAt?: number;
        createdByRelation?: 'consult' | 'delegated';
        createdBySessionId?: string;
        id: string;
    }>,
) {
    const calls: string[] = [];
    const focusMainWindow = vi.fn(() => {
        calls.push('focus');
        return Promise.resolve({} as never);
    });
    const request = vi.fn((method: string) => {
        calls.push(method);
        if (method === 'app.bootstrap') return Promise.resolve({ sessions });
        if (method === 'session.select') return Promise.resolve({});
        return Promise.reject(new Error(`Unexpected method: ${method}`));
    });
    return {
        calls,
        focusMainWindow,
        options: {
            focusMainWindow,
            logger: (): undefined => undefined,
            supervisor: { request } as unknown as DesktopServerConnection,
        },
        request,
    };
}

describe('Agent notification activation', () => {
    beforeEach(() => vi.clearAllMocks());

    it('forwards accepted native attention decisions as content-free history events', () => {
        const sendEvent = vi.fn();
        const test = harness([]);
        const coordinator = createDesktopAgentNotifications({
            ...test.options,
            delivery: { show: vi.fn() },
            isSessionShown: () => false,
            sendEvent,
        });
        const options = vi.mocked(createAgentNotificationCoordinator).mock.calls[0][0];
        const decision = {
            attentionGeneration: 1,
            attentionKind: 'waiting' as const,
            sessionId: 'session-1',
            durationMs: 1_000,
        };
        options.onDecision?.({ ...decision, outcome: 'disabled' });
        expect(sendEvent).not.toHaveBeenCalled();
        options.onDecision?.({ ...decision, outcome: 'shown' });
        expect(sendEvent).toHaveBeenCalledExactlyOnceWith({
            event: 'agent.notification',
            payload: { sessionId: 'session-1', attentionKind: 'waiting' },
        });
        coordinator.dispose();
    });
});
