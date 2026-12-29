// oxlint-disable typescript/require-await -- Async subscription fakes in tests have no await body.

import type { Principal } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { DASHBOARD_COALESCE_MS, MobileGatewaySubscriptions } from '../subscriptions';

const principal: Principal = {
    kind: 'paired-device',
    id: 'paired-device:device_1234567890abcdef1234567890abcdef',
    deviceId: 'device_1234567890abcdef1234567890abcdef',
    generation: 1,
    role: 'control',
    projectIds: ['project-1'],
};

describe('MobileGatewaySubscriptions dashboard coalescing', () => {
    it('coalesces rapid dashboard.changed bursts into leading and trailing hints', async () => {
        vi.useFakeTimers();
        try {
            let now = 1_000;
            const sent: unknown[] = [];
            const subscriptions = new MobileGatewaySubscriptions({
                authorize: async () => {},
                currentPrincipal: () => principal,
                matches: async () => true,
                now: () => now,
                randomId: () => 'subscription-1',
                send: async (payload) => {
                    sent.push(payload);
                },
                terminate: vi.fn(),
                connectionId: 'connection-1',
            });
            const id = await subscriptions.subscribe({ kind: 'dashboard' });
            subscriptions.activate(id);
            for (let index = 0; index < 5; index += 1) {
                now += 20;
                subscriptions.publish({
                    event: 'state.changed',
                    payload: { kind: 'full', reason: 'unknown' },
                });
            }
            await vi.advanceTimersByTimeAsync(0);
            expect(sent).toHaveLength(1);
            now += DASHBOARD_COALESCE_MS;
            await vi.advanceTimersByTimeAsync(DASHBOARD_COALESCE_MS);
            expect(sent).toHaveLength(2);
            expect(sent[0]).toMatchObject({ kind: 'dashboard.changed', sequence: 0 });
            expect(sent[1]).toMatchObject({ kind: 'dashboard.changed', sequence: 1 });
            subscriptions.close();
        } finally {
            vi.useRealTimers();
        }
    });
});
