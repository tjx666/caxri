// oxlint-disable typescript/require-await -- Async authorization and send fakes keep the Promise contract.

import type { Principal } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { MobileSocketClosingError } from '../sealed-payload';
import { MobileGatewaySubscriptions } from '../subscriptions';

const principal: Principal = {
    kind: 'paired-device',
    id: 'paired-device:device-1',
    deviceId: 'device-1',
    generation: 1,
    role: 'control',
    projectIds: ['project-1'],
};

describe('MobileGatewaySubscriptions stability', () => {
    it('serializes overflow resync-required behind in-flight sends with monotonic sequence', async () => {
        const releaseFirst = Promise.withResolvers<void>();
        const sent: Array<{ kind: string; sequence: number }> = [];
        let isFirstCall = true;
        const subscriptions = new MobileGatewaySubscriptions({
            authorize: async () => {},
            currentPrincipal: () => principal,
            matches: async () => true,
            randomId: () => 'overflow-sub',
            send: async (payload) => {
                const event = payload as { kind: string; sequence: number };
                sent.push({ kind: event.kind, sequence: event.sequence });
                if (isFirstCall) {
                    isFirstCall = false;
                    await releaseFirst.promise;
                }
            },
            terminate: vi.fn(),
            connectionId: 'connection-1',
        });
        const id = await subscriptions.subscribe({ kind: 'changes', sessionId: 'session-1' });
        subscriptions.activate(id);
        for (let index = 0; index < 33; index += 1) {
            subscriptions.publish({
                event: 'git.changed',
                payload: {
                    repositoryIds: ['repo-1'],
                    sessionIds: ['session-1'],
                    scope: 'status',
                },
            });
        }
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        releaseFirst.resolve();
        await vi.waitFor(() => expect(sent.at(-1)?.kind).toBe('resync-required'));
        expect(sent.map((item) => item.sequence)).toEqual(sent.map((_, index) => index));
        subscriptions.close();
    });

    it('does not terminate with sendFailed when sending hits MobileSocketClosingError', async () => {
        const terminate = vi.fn();
        const subscriptions = new MobileGatewaySubscriptions({
            authorize: async () => {},
            currentPrincipal: () => principal,
            matches: async () => true,
            randomId: () => 'closing-sub',
            send: async () => {
                throw new MobileSocketClosingError('closing');
            },
            terminate,
            connectionId: 'connection-1',
        });
        const id = await subscriptions.subscribe({ kind: 'dashboard' });
        subscriptions.activate(id);
        subscriptions.publish({
            event: 'state.changed',
            payload: { kind: 'full', reason: 'unknown' },
        });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(terminate).not.toHaveBeenCalled();
        subscriptions.close();
    });
});
