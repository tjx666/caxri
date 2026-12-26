import { MOBILE_SPEED_TEST_MAX_BYTES } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { isMobileGatewayMethodAllowedForRole } from '../../role-methods';
import {
    computeJitteredBackoff,
    handleMobileSpeedTest,
    RelayConnectorTelemetry,
} from '../telemetry';

describe('RelayConnectorTelemetry', () => {
    it('tracks online duration, reconnect counts, standby state, and ping RTT', () => {
        const telemetry = new RelayConnectorTelemetry();
        expect(telemetry.snapshot()).toEqual({ standbyReady: false, reconnectCount: 0 });
        expect(telemetry.shouldProbePing(1_000)).toBe(true);

        telemetry.markOnline(1_000);
        expect(telemetry.snapshot()).toEqual({
            standbyReady: false,
            connectedSince: 1_000,
            reconnectCount: 0,
        });

        telemetry.setStandbyReady(true);
        telemetry.markPingSent(1_200);
        expect(telemetry.shouldProbePing(2_000)).toBe(false);

        telemetry.recordPong(1_242.4);
        expect(telemetry.snapshot()).toEqual({
            pingRttMs: 42,
            pingSampledAt: 1_242.4,
            standbyReady: true,
            connectedSince: 1_000,
            reconnectCount: 0,
        });
        // Respects the 4s cooldown after a completed sample.
        expect(telemetry.shouldProbePing(4_000)).toBe(false);
        expect(telemetry.shouldProbePing(5_300)).toBe(true);

        // An unanswered ping stops blocking probes after 10s.
        telemetry.markPingSent(6_000);
        expect(telemetry.shouldProbePing(15_999)).toBe(false);
        expect(telemetry.shouldProbePing(16_000)).toBe(true);

        // Going offline clears live session fields but preserves reconnect history and last RTT sample.
        telemetry.markOffline();
        expect(telemetry.snapshot()).toEqual({
            pingRttMs: 42,
            pingSampledAt: 1_242.4,
            standbyReady: false,
            reconnectCount: 0,
        });

        telemetry.markOnline(20_000);
        expect(telemetry.snapshot().reconnectCount).toBe(1);
        expect(telemetry.snapshot().connectedSince).toBe(20_000);
    });

    it('ignores pong without a matching sent ping', () => {
        const telemetry = new RelayConnectorTelemetry();
        telemetry.recordPong(500);
        expect(telemetry.snapshot().pingRttMs).toBeUndefined();
    });
});

describe('computeJitteredBackoff', () => {
    it('scales exponentially with ceiling and applies 0.5x to 1.0x jitter', () => {
        expect(computeJitteredBackoff(1, 1_000, 30_000, () => 0)).toBe(500);
        expect(computeJitteredBackoff(1, 1_000, 30_000, () => 1)).toBe(1_000);
        expect(computeJitteredBackoff(3, 1_000, 30_000, () => 0.5)).toBe(3_000);
        expect(computeJitteredBackoff(10, 1_000, 30_000, () => 1)).toBe(30_000);
    });
});

describe('handleMobileSpeedTest', () => {
    it('echoes serverTime for ping, counts UTF-8 bytes for upload, and returns bounded download payloads', () => {
        expect(handleMobileSpeedTest({ mode: 'ping' }, () => 1_234)).toEqual({
            serverTime: 1_234,
            receivedBytes: 0,
        });

        expect(handleMobileSpeedTest({ mode: 'upload', payload: 'abcé' }, () => 2_000)).toEqual({
            serverTime: 2_000,
            receivedBytes: 5,
        });

        const download = handleMobileSpeedTest(
            { mode: 'download', responseBytes: MOBILE_SPEED_TEST_MAX_BYTES },
            () => 3_000,
        );
        expect(download.serverTime).toBe(3_000);
        expect(download.receivedBytes).toBe(0);
        expect(download.payload?.length).toBe(MOBILE_SPEED_TEST_MAX_BYTES);
    });
});

describe('mobile connection diagnostic role admission', () => {
    it.each(['view', 'reply', 'control'] as const)(
        'allows diagnostics and speed tests for %s devices',
        (role) => {
            expect(isMobileGatewayMethodAllowedForRole(role, 'mobile.connection.diagnostics')).toBe(
                true,
            );
            expect(isMobileGatewayMethodAllowedForRole(role, 'mobile.connection.speedTest')).toBe(
                true,
            );
        },
    );
});
