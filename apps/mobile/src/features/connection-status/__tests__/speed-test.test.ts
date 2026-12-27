import { describe, expect, it, vi } from 'vitest';

import {
    MobileConnectionClosedError,
    MobileGatewayTimeoutError,
} from '../../connection/mobile-gateway-errors';
import { classifySpeedTestError, runConnectionSpeedTest } from '../speed-test';

describe('runConnectionSpeedTest', () => {
    it('runs ping, download, and upload phases and emits bounded progress samples', async () => {
        let clock = 0;
        const now = () => clock;
        const invoke = vi.fn(
            (parameters: { mode: string; payload?: string; responseBytes?: number }) => {
                if (parameters.mode === 'ping') {
                    clock += 40;
                    return Promise.resolve({ serverTime: 1_000, receivedBytes: 0 });
                }
                if (parameters.mode === 'download') {
                    clock += 100;
                    const size = parameters.responseBytes ?? 0;
                    return Promise.resolve({
                        serverTime: 1_000,
                        receivedBytes: 0,
                        payload: 'x'.repeat(size),
                    });
                }
                clock += 100;
                return Promise.resolve({
                    serverTime: 1_000,
                    receivedBytes: parameters.payload?.length ?? 0,
                });
            },
        );
        const phases = new Set<string>();
        const result = await runConnectionSpeedTest({
            invoke,
            now,
            pingCount: 3,
            phaseDurationMs: 500,
            maxPhaseBytes: 256_000,
            sampleIntervalMs: 100,
            onProgress: (progress) => {
                phases.add(progress.phase);
            },
        });

        expect([...phases]).toEqual(['ping', 'download', 'upload', 'done']);
        expect(result.idleMedianRttMs).toBe(40);
        expect(result.jitterMs).toBe(0);
        expect(result.downloadBytes).toBeGreaterThan(0);
        expect(result.uploadBytes).toBeGreaterThan(0);
        expect(result.downloadBytesPerSec).toBeGreaterThan(0);
        expect(result.uploadBytesPerSec).toBeGreaterThan(0);
        expect(result.samples.length).toBeGreaterThan(0);
    });

    it('stops cleanly when aborted', async () => {
        const controller = new AbortController();
        const invoke = vi.fn(() => {
            controller.abort();
            return Promise.resolve({ serverTime: 1_000, receivedBytes: 0 });
        });
        await expect(
            runConnectionSpeedTest({
                invoke,
                signal: controller.signal,
                pingCount: 5,
            }),
        ).rejects.toThrow('cancelled');
        expect(invoke).toHaveBeenCalledOnce();
    });

    it('classifies speed test failures into closed error codes', () => {
        const aborted = new AbortController();
        aborted.abort();
        expect(classifySpeedTestError(new Error('anything'), aborted.signal)).toBe('cancelled');
        expect(classifySpeedTestError(new MobileConnectionClosedError())).toBe('disconnected');
        expect(classifySpeedTestError(new MobileGatewayTimeoutError())).toBe('timeout');
        expect(classifySpeedTestError(new Error('boom'))).toBe('failed');
    });
});
