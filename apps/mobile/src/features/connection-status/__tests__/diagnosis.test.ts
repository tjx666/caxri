import { describe, expect, it } from 'vitest';

import { computeRttStats } from '../chart-geometry';
import {
    buildStabilitySegments,
    canManualReconnect,
    connectionEventTag,
    diagnoseConnection,
} from '../diagnosis';

const healthyStats = computeRttStats([{ rttMs: 40 }, { rttMs: 45 }, { rttMs: 50 }]);

describe('diagnoseConnection', () => {
    it('distinguishes unreachable Relay from offline Mac and unauthorized credential', () => {
        expect(
            diagnoseConnection({
                status: 'stale',
                route: null,
                relayConfigured: true,
                relayFailure: 'unauthorized',
                relayHealth: {
                    kind: 'ok',
                    rttMs: 40,
                    sampledAt: 1,
                    protocolVersion: 1,
                    hosts: 1,
                    connections: 1,
                    standbys: 1,
                    pending: 0,
                },
                diagnostics: null,
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: null,
            }).code,
        ).toBe('relay-unauthorized');

        expect(
            diagnoseConnection({
                status: 'stale',
                route: null,
                relayConfigured: true,
                relayFailure: null,
                relayHealth: { kind: 'unreachable', reason: 'timeout', sampledAt: 1 },
                diagnostics: null,
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: null,
            }).code,
        ).toBe('relay-unreachable');

        expect(
            diagnoseConnection({
                status: 'stale',
                route: null,
                relayConfigured: true,
                relayFailure: 'host-offline',
                relayHealth: { kind: 'unreachable', reason: 'timeout', sampledAt: 1 },
                diagnostics: null,
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: null,
            }).code,
        ).toBe('host-offline');

        expect(
            diagnoseConnection({
                status: 'stale',
                route: null,
                relayConfigured: true,
                relayFailure: 'host-offline',
                relayHealth: {
                    kind: 'ok',
                    rttMs: 40,
                    sampledAt: 1,
                    protocolVersion: 1,
                    hosts: 0,
                    connections: 0,
                    standbys: 0,
                    pending: 0,
                },
                diagnostics: null,
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: null,
            }).code,
        ).toBe('host-offline');
    });

    it('identifies overloaded Relay, phone leg bottleneck, Mac leg bottleneck, bufferbloat, and healthy links', () => {
        expect(
            diagnoseConnection({
                status: 'connected',
                route: 'relay',
                relayConfigured: true,
                relayFailure: null,
                relayHealth: {
                    kind: 'ok',
                    rttMs: 40,
                    sampledAt: 1,
                    protocolVersion: 1,
                    hosts: 4,
                    connections: 12,
                    standbys: 2,
                    pending: 10,
                    bufferedBytes: 1_024,
                    maxBufferedBytes: 67_108_864,
                },
                diagnostics: null,
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: null,
            }),
        ).toMatchObject({ code: 'relay-overloaded', params: { connections: 12, pending: 10 } });

        expect(
            diagnoseConnection({
                status: 'connected',
                route: 'relay',
                relayConfigured: true,
                relayFailure: null,
                relayHealth: {
                    kind: 'ok',
                    rttMs: 320,
                    sampledAt: 1,
                    protocolVersion: 1,
                    hosts: 1,
                    connections: 1,
                    standbys: 1,
                    pending: 0,
                },
                diagnostics: {
                    sampledAt: 1,
                    route: 'relay',
                    serverBufferedBytes: 0,
                    relay: {
                        configured: true,
                        state: 'online',
                        pingRttMs: 40,
                        standbyReady: true,
                        reconnectCount: 0,
                    },
                },
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: null,
            }).code,
        ).toBe('phone-leg-slow');

        expect(
            diagnoseConnection({
                status: 'connected',
                route: 'relay',
                relayConfigured: true,
                relayFailure: null,
                relayHealth: {
                    kind: 'ok',
                    rttMs: 40,
                    sampledAt: 1,
                    protocolVersion: 1,
                    hosts: 1,
                    connections: 1,
                    standbys: 1,
                    pending: 0,
                },
                diagnostics: {
                    sampledAt: 1,
                    route: 'relay',
                    serverBufferedBytes: 0,
                    relay: {
                        configured: true,
                        state: 'online',
                        pingRttMs: 340,
                        standbyReady: true,
                        reconnectCount: 0,
                    },
                },
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: null,
            }).code,
        ).toBe('mac-leg-slow');

        expect(
            diagnoseConnection({
                status: 'connected',
                route: 'relay',
                relayConfigured: true,
                relayFailure: null,
                relayHealth: null,
                diagnostics: {
                    sampledAt: 1,
                    route: 'relay',
                    serverBufferedBytes: 0,
                    relay: {
                        configured: true,
                        state: 'online',
                        pingRttMs: 340,
                        standbyReady: true,
                        reconnectCount: 0,
                    },
                },
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: null,
            }).code,
        ).toBe('relay-healthy');

        expect(
            diagnoseConnection({
                status: 'connected',
                route: 'relay',
                relayConfigured: true,
                relayFailure: null,
                relayHealth: {
                    kind: 'ok',
                    rttMs: 50,
                    sampledAt: 1,
                    protocolVersion: 1,
                    hosts: 1,
                    connections: 1,
                    standbys: 1,
                    pending: 0,
                },
                diagnostics: null,
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: {
                    completedAt: 1,
                    idleMedianRttMs: 60,
                    jitterMs: 8,
                    downloadBytesPerSec: 600_000,
                    downloadBytes: 2_000_000,
                    downloadDurationMs: 3_000,
                    downloadLoadedRttMs: 300,
                    uploadBytesPerSec: 400_000,
                    uploadBytes: 1_200_000,
                    uploadDurationMs: 3_000,
                    uploadLoadedRttMs: 180,
                    samples: [],
                },
            }).code,
        ).toBe('bufferbloat');

        expect(
            diagnoseConnection({
                status: 'connected',
                route: 'direct',
                relayConfigured: false,
                relayFailure: null,
                relayHealth: null,
                diagnostics: null,
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: null,
            }).code,
        ).toBe('direct-healthy');

        expect(
            diagnoseConnection({
                status: 'connected',
                route: 'direct',
                relayConfigured: true,
                relayFailure: null,
                relayHealth: {
                    kind: 'ok',
                    rttMs: 40,
                    sampledAt: 1,
                    protocolVersion: 1,
                    hosts: 4,
                    connections: 12,
                    standbys: 2,
                    pending: 25,
                    bufferedBytes: 10_000_000,
                    maxBufferedBytes: 67_108_864,
                },
                diagnostics: null,
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: null,
            }).code,
        ).toBe('direct-healthy');
    });

    it('maps known event reasons and routes to i18n keys and preserves unknown reasons', () => {
        expect(connectionEventTag({ reason: 'heartbeat-timeout', route: 'relay' })).toEqual({
            key: 'connectionStatus.events.reason.heartbeatTimeout',
        });
        expect(connectionEventTag({ reason: 'network-reconnect' })).toEqual({
            key: 'connectionStatus.events.reason.networkReconnect',
        });
        expect(connectionEventTag({ reason: 'custom-code' })).toEqual({ raw: 'custom-code' });
        expect(connectionEventTag({ route: 'direct' })).toEqual({
            key: 'connectionStatus.route.direct',
        });
        expect(connectionEventTag({ route: 'relay' })).toEqual({
            key: 'connectionStatus.route.relay',
        });
        expect(connectionEventTag({})).toBeNull();
    });

    it('projects connection events onto trailing stability segments', () => {
        const segments = buildStabilitySegments(
            [
                { at: 1_000, kind: 'connected', route: 'relay' },
                { at: 5_000, kind: 'disconnected', reason: 'heartbeat-timeout' },
                { at: 6_500, kind: 'connected', route: 'relay' },
            ],
            10_000,
            10_000,
            10,
        );
        expect(segments).toEqual([
            'connected',
            'connected',
            'connected',
            'connected',
            'offline',
            'offline',
            'connected',
            'connected',
            'connected',
            'connected',
        ]);
    });

    it('hides manual reconnect whenever manualRetryAction ignores the current state', () => {
        expect(canManualReconnect('connected', true)).toBe(true);
        expect(canManualReconnect('stale', true)).toBe(true);
        expect(canManualReconnect('connecting', true)).toBe(true);
        expect(canManualReconnect('version-mismatch', true)).toBe(false);
        expect(canManualReconnect('unpaired', false)).toBe(false);
        expect(canManualReconnect('unpaired', true)).toBe(false);
        expect(canManualReconnect('revoked', false)).toBe(false);
        expect(canManualReconnect('revoked', true)).toBe(false);
    });
});
