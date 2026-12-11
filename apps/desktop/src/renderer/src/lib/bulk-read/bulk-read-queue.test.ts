import { CaxriError, SERVER_BUSY_DETAILS } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { createBulkReadQueue } from './bulk-read-queue';

const busy = () => new CaxriError('CAPACITY', 'busy', SERVER_BUSY_DETAILS);
const sleep = (milliseconds: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

describe('createBulkReadQueue', () => {
    it('never has more reads in flight than the concurrency limit', async () => {
        const queue = createBulkReadQueue({ concurrency: 3 });
        let inFlight = 0;
        let peak = 0;
        const results = await Promise.all(
            Array.from({ length: 50 }, (_, index) =>
                queue.run(async () => {
                    inFlight += 1;
                    peak = Math.max(peak, inFlight);
                    await sleep(1);
                    inFlight -= 1;
                    return index;
                }),
            ),
        );
        expect(peak).toBe(3);
        expect(results).toEqual(Array.from({ length: 50 }, (_, index) => index));
    });

    it('retries a busy rejection after a delay and then succeeds', async () => {
        const waits: number[] = [];
        const queue = createBulkReadQueue({
            retryDelaysMs: [10, 20],
            wait: (milliseconds) => {
                waits.push(milliseconds);
                return Promise.resolve();
            },
        });
        let calls = 0;
        const value = await queue.run(() => {
            calls += 1;
            return calls < 3 ? Promise.reject(busy()) : Promise.resolve('ok');
        });
        expect(value).toBe('ok');
        expect(waits).toEqual([10, 20]);
    });

    it('surfaces the rejection once the retry budget is spent and does not retry other failures', async () => {
        const queue = createBulkReadQueue({
            retryDelaysMs: [1],
            wait: () => Promise.resolve(),
        });
        let calls = 0;
        await expect(
            queue.run(() => {
                calls += 1;
                return Promise.reject(busy());
            }),
        ).rejects.toMatchObject({ code: 'CAPACITY' });
        expect(calls).toBe(2);
        calls = 0;
        await expect(
            queue.run(() => {
                calls += 1;
                return Promise.reject(new CaxriError('NOT_FOUND', 'gone'));
            }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        expect(calls).toBe(1);
    });

    it('frees the slot while a rejected read waits to retry', async () => {
        const queue = createBulkReadQueue({
            concurrency: 1,
            retryDelaysMs: [1],
            wait: () => sleep(20),
        });
        const order: string[] = [];
        let first = 0;
        const slow = queue.run(() => {
            first += 1;
            if (first === 1) return Promise.reject(busy());
            order.push('retry');
            return Promise.resolve();
        });
        const other = queue.run(() => {
            order.push('other');
            return Promise.resolve();
        });
        await Promise.all([slow, other]);
        expect(order).toEqual(['other', 'retry']);
    });
});
