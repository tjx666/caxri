import { CaxriError } from '@caxri/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    request: vi.fn<(...arguments_: unknown[]) => Promise<unknown>>(() => Promise.resolve(null)),
}));

vi.mock('../../../../lib/caxri', () => ({ caxri: { request: mocks.request } }));

import { dismissToast, getToasts } from '../../../../stores/toasts';
import { createBackgroundReconciliationRunner } from '../file-operation-reconciliation';

beforeEach(() => vi.stubGlobal('window', globalThis));

afterEach(() => {
    vi.useRealTimers();
    mocks.request.mockClear();
    dismissToast();
    vi.unstubAllGlobals();
});

describe('createBackgroundReconciliationRunner', () => {
    it('retries passive background recovery silently with bounded backoff on transient failures', async () => {
        vi.useFakeTimers();
        let attempts = 0;
        const load = vi.fn(() => {
            attempts += 1;
            if (attempts <= 2)
                return Promise.reject(new CaxriError('TIMEOUT', 'Request timed out'));
            return Promise.resolve();
        });
        const runner = createBackgroundReconciliationRunner(load);

        await runner.request();
        expect(load).toHaveBeenCalledTimes(1);
        expect(getToasts()).toEqual([]);

        await vi.advanceTimersByTimeAsync(999);
        expect(load).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(load).toHaveBeenCalledTimes(2);
        expect(getToasts()).toEqual([]);

        await vi.advanceTimersByTimeAsync(1_999);
        expect(load).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(load).toHaveBeenCalledTimes(3);
        expect(getToasts()).toEqual([]);

        // A later failure starts backoff from the base interval again.
        load.mockRejectedValueOnce(new CaxriError('UNAVAILABLE', 'Server busy'));
        await runner.request();
        expect(load).toHaveBeenCalledTimes(4);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(load).toHaveBeenCalledTimes(5);
        expect(getToasts()).toEqual([]);

        runner.dispose();
    });

    it('does not schedule a retry or toast when background recovery is cancelled or disposed', async () => {
        vi.useFakeTimers();
        const load = vi.fn<() => Promise<void>>(() =>
            Promise.reject(new CaxriError('CANCELLED', 'Cancelled')),
        );
        const runner = createBackgroundReconciliationRunner(load);

        await runner.request();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(load).toHaveBeenCalledTimes(1);
        expect(getToasts()).toEqual([]);

        const pending = Promise.withResolvers<void>();
        load.mockImplementationOnce(() => pending.promise);
        const inFlight = runner.request();
        runner.dispose();
        pending.reject(new CaxriError('TIMEOUT', 'Timed out after dispose'));
        await inFlight;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(load).toHaveBeenCalledTimes(2);
        expect(getToasts()).toEqual([]);
    });

    it('cancels a pending retry timer when a fresh trigger runs immediately', async () => {
        vi.useFakeTimers();
        const load = vi
            .fn<() => Promise<void>>()
            .mockRejectedValueOnce(new CaxriError('TIMEOUT', 'Timed out'))
            .mockResolvedValueOnce(undefined);
        const runner = createBackgroundReconciliationRunner(load);

        await runner.request();
        expect(load).toHaveBeenCalledTimes(1);

        await runner.request();
        expect(load).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(30_000);
        expect(load).toHaveBeenCalledTimes(2);
        expect(getToasts()).toEqual([]);

        runner.dispose();
    });
});
