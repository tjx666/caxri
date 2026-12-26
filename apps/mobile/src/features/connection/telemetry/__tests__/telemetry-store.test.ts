import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMobileConnectionTelemetryStore } from '../telemetry-store';

describe('createMobileConnectionTelemetryStore', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('caps RTT samples at 60 and keeps timeout markers as null', () => {
        let clock = 1_000;
        const store = createMobileConnectionTelemetryStore({ now: () => clock });
        const listener = vi.fn();
        store.subscribe(listener);

        for (let index = 0; index < 65; index += 1) {
            clock += 1_000;
            if (index === 62) store.recordTimeout('probe', 'relay');
            else store.recordRtt(index * 2, 'heartbeat', 'relay');
        }

        const snapshot = store.getSnapshot();
        expect(snapshot.rttSamples).toHaveLength(60);
        expect(snapshot.rttSamples[0]?.rttMs).toBe(10);
        expect(snapshot.rttSamples.find((sample) => sample.rttMs === null)).toEqual({
            at: 64_000,
            rttMs: null,
            source: 'probe',
            route: 'relay',
        });
        expect(listener).toHaveBeenCalledTimes(65);
    });

    it('aggregates rolling 1-second traffic buckets and throttles notifications to 500ms', () => {
        let clock = 10_000;
        const store = createMobileConnectionTelemetryStore({
            now: () => clock,
            trafficNotifyIntervalMs: 500,
        });
        const listener = vi.fn();
        store.subscribe(listener);

        store.recordBytesReceived(1_000);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(store.getSnapshot().sessionBytesDown).toBe(1_000);

        clock += 100;
        store.recordBytesSent(250);
        store.recordBytesReceived(500);
        // Throttled: listener has not fired a second time yet.
        expect(listener).toHaveBeenCalledTimes(1);

        clock += 400;
        vi.advanceTimersByTime(400);
        expect(listener).toHaveBeenCalledTimes(2);
        expect(store.getSnapshot().trafficBuckets).toEqual([
            { second: 10, bytesUp: 250, bytesDown: 1_500 },
        ]);

        // Advance past the 60s window and verify old buckets drop while session totals remain.
        clock += 62_000;
        store.recordBytesReceived(300);
        const snapshot = store.getSnapshot();
        expect(snapshot.sessionBytesDown).toBe(1_800);
        expect(snapshot.sessionBytesUp).toBe(250);
        expect(snapshot.trafficBuckets).toEqual([{ second: 72, bytesUp: 0, bytesDown: 300 }]);
    });

    it('tracks connection lifecycle, handshake timings, reconnect counts, and reset', () => {
        let clock = 5_000;
        const store = createMobileConnectionTelemetryStore({ now: () => clock });

        store.recordConnected({
            route: 'relay',
            endpoint: 'relay.example.test',
            handshake: { graceMs: 300, openMs: 420, relayReadyMs: 310, handshakeMs: 590 },
        });
        expect(store.getSnapshot()).toMatchObject({
            connectionStartedAt: 5_000,
            reconnectCount: 0,
            activeRoute: 'relay',
            activeEndpoint: 'relay.example.test',
            lastHandshake: { graceMs: 300, openMs: 420, relayReadyMs: 310, handshakeMs: 590 },
        });

        clock = 9_000;
        store.recordReconnecting('network-reconnect');
        expect(store.getSnapshot()).toMatchObject({
            connectionStartedAt: null,
            activeRoute: null,
            activeEndpoint: null,
        });

        clock = 10_000;
        store.recordConnected({ route: 'relay', endpoint: 'relay.example.test' });
        clock = 11_000;
        store.recordDisconnected('heartbeat-timeout');
        expect(store.getSnapshot()).toMatchObject({
            connectionStartedAt: null,
            lastDisconnectedAt: 11_000,
            activeRoute: null,
            activeEndpoint: null,
        });

        clock = 12_000;
        store.recordFailed('host-offline');
        clock = 13_000;
        store.recordConnected({ route: 'direct', endpoint: '192.168.1.2:4180' });
        expect(store.getSnapshot().reconnectCount).toBe(2);
        expect(store.getSnapshot().events.map((event) => event.kind)).toEqual([
            'connected',
            'reconnecting',
            'connected',
            'disconnected',
            'failed',
            'connected',
        ]);

        store.reset();
        expect(store.getSnapshot()).toEqual({
            rttSamples: [],
            trafficBuckets: [],
            events: [],
            sessionBytesUp: 0,
            sessionBytesDown: 0,
            connectionStartedAt: null,
            lastDisconnectedAt: null,
            reconnectCount: 0,
            lastHandshake: null,
            activeEndpoint: null,
            activeRoute: null,
        });
    });

    it('caps events at 40 entries', () => {
        const store = createMobileConnectionTelemetryStore({ now: () => 1_000 });
        for (let index = 0; index < 45; index += 1) store.recordFailed(`err-${index}`);
        const events = store.getSnapshot().events;
        expect(events).toHaveLength(40);
        expect(events[0]?.reason).toBe('err-5');
        expect(events.at(-1)?.reason).toBe('err-44');
    });
});
