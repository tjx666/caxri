import { describe, expect, it } from 'vitest';

import { computeRttStats } from '../chart-geometry';
import { buildStabilitySegments, diagnoseConnection } from '../diagnosis';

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
                    version: '1.0.0',
                    hosts: 1,
                    splices: 1,
                    pending: 0,
                    maxSplices: 64,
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
                relayHealth: {
                    kind: 'ok',
                    rttMs: 40,
                    sampledAt: 1,
                    version: '1.0.0',
                    hosts: 0,
                    splices: 0,
                    pending: 0,
                    maxSplices: 64,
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
                    version: '1.0.0',
                    hosts: 4,
                    splices: 60,
                    pending: 0,
                    maxSplices: 64,
                },
                diagnostics: null,
                rttStats: healthyStats,
                events: [],
                reconnectCount: 0,
                speedTestResult: null,
            }).code,
        ).toBe('relay-overloaded');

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
                    version: '1.0.0',
                    hosts: 1,
                    splices: 1,
                    pending: 0,
                    maxSplices: 64,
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
                    version: '1.0.0',
                    hosts: 1,
                    splices: 1,
                    pending: 0,
                    maxSplices: 64,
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
                relayHealth: {
                    kind: 'ok',
                    rttMs: 50,
                    sampledAt: 1,
                    version: '1.0.0',
                    hosts: 1,
                    splices: 1,
                    pending: 0,
                    maxSplices: 64,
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
});
