import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';

import { relayCloseCodes } from '@caxri/mobile-transport';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type WebSocket from 'ws';

import type { SpliceEnd } from '../splice';
import { closeOverBudgetSplices, Splice } from '../splice';

/**
 * A socket double whose send buffer the test controls, since loopback sockets drain too fast to cross a watermark.
 */
// eslint-disable-next-line unicorn/prefer-event-target -- doubles a `ws` socket, which is a Node EventEmitter
class FakeSocket extends EventEmitter {
    bufferedAmount = 0;
    isPaused = false;
    readyState = 1;
    readonly sent: Array<{ data: unknown; binary: boolean }> = [];
    closedWith?: { code: number; reason?: unknown };

    send(data: unknown, options: { binary: boolean }, callback?: (error?: Error) => void): void {
        this.sent.push({ data, binary: options.binary });
        callback?.();
    }

    pause(): void {
        this.isPaused = true;
    }

    resume(): void {
        this.isPaused = false;
    }

    close(code: number, reason?: unknown): void {
        if (this.readyState === 3) return;
        this.closedWith = { code, reason };
        this.readyState = 3;
        this.emit('close', code, reason ?? Buffer.alloc(0));
    }

    terminate(): void {
        this.close(1006);
    }
}

const limits = {
    pauseAboveBytes: 100,
    resumeBelowBytes: 10,
    maxDirectionBufferedBytes: 1_000,
    maxPausedMs: 200,
};

const splice = (options?: {
    initialBytesUp?: number;
    now?: () => number;
    recordedCause?: (socket: WebSocket) => 'heartbeat-timeout' | undefined;
}) => {
    const client = new FakeSocket();
    const host = new FakeSocket();
    const ends: SpliceEnd[] = [];
    const instance = new Splice({
        client: client as unknown as WebSocket,
        host: host as unknown as WebSocket,
        hostId: 'a'.repeat(32),
        keyHash: 'b'.repeat(64),
        limits,
        initialBytesUp: options?.initialBytesUp,
        now: options?.now,
        recordedCause: options?.recordedCause,
        onEnd: (end) => ends.push(end),
    });
    return { client, host, ends, instance };
};

afterEach(() => {
    vi.useRealTimers();
});

describe('Splice', () => {
    it('forwards frames with their binary flag in both directions', () => {
        const { client, host, ends } = splice();
        client.emit('message', Buffer.from('text'), false);
        host.emit('message', Buffer.from([1, 2]), true);
        expect(host.sent).toEqual([{ data: Buffer.from('text'), binary: false }]);
        expect(client.sent).toEqual([{ data: Buffer.from([1, 2]), binary: true }]);
        client.close(1000);
        expect(ends[0]).toMatchObject({ cause: 'client-closed', bytesUp: 4, bytesDown: 2 });
    });

    it('pauses the source above the high watermark and resumes below the low one', () => {
        vi.useFakeTimers();
        const { client, host } = splice();
        host.bufferedAmount = 150;
        client.emit('message', Buffer.from('x'), false);
        expect(client.isPaused).toBe(true);

        host.bufferedAmount = 50;
        vi.advanceTimersByTime(50);
        expect(client.isPaused).toBe(true);
        host.bufferedAmount = 5;
        vi.advanceTimersByTime(50);
        expect(client.isPaused).toBe(false);
    });

    it('ends both sides as capacity when a direction stays paused too long or overflows', () => {
        vi.useFakeTimers();
        const stuck = splice();
        stuck.host.bufferedAmount = 150;
        stuck.client.emit('message', Buffer.from('x'), false);
        expect(stuck.client.isPaused).toBe(true);
        vi.advanceTimersByTime(300);
        expect(stuck.client.isPaused).toBe(false);
        expect(stuck.client.closedWith?.code).toBe(relayCloseCodes.capacity);
        expect(stuck.host.closedWith?.code).toBe(1006);
        expect(stuck.ends[0]).toMatchObject({
            cause: 'capacity',
            backpressurePauses: 1,
        });
        expect(stuck.ends[0]?.pausedMs).toBeGreaterThanOrEqual(200);
        expect(stuck.ends[0]?.closeCode).toBeUndefined();

        const flooded = splice();
        flooded.client.bufferedAmount = 2_000;
        flooded.host.emit('message', Buffer.from('x'), false);
        expect(flooded.host.closedWith?.code).toBe(relayCloseCodes.capacity);
        expect(flooded.client.closedWith?.code).toBe(1006);
        expect(flooded.ends[0]?.closeCode).toBeUndefined();
    });

    it('records peer closeCode, initialBytesUp, and omits backpressure fields when unused', () => {
        const clean = splice({ initialBytesUp: 42 });
        clean.client.emit('message', Buffer.from('hi'), false);
        clean.client.close(4001, Buffer.from('bye'));
        expect(clean.ends[0]).toMatchObject({
            cause: 'client-closed',
            bytesUp: 44,
            closeCode: 4001,
        });
        expect(clean.ends[0]?.backpressurePauses).toBeUndefined();
        expect(clean.ends[0]?.pausedMs).toBeUndefined();

        const timedOut = splice({ recordedCause: () => 'heartbeat-timeout' });
        timedOut.host.close(1006);
        expect(timedOut.ends[0]?.cause).toBe('heartbeat-timeout');
        expect(timedOut.ends[0]?.closeCode).toBeUndefined();
    });

    it('tracks backpressure pause count and duration across resume and resumes on peer close', () => {
        vi.useFakeTimers();
        let now = 1_000;
        const paused = splice({ now: () => now });
        paused.host.bufferedAmount = 150;
        paused.client.emit('message', Buffer.from('a'), false);
        expect(paused.client.isPaused).toBe(true);

        now = 1_080;
        paused.host.bufferedAmount = 0;
        vi.advanceTimersByTime(30);
        expect(paused.client.isPaused).toBe(false);

        paused.host.bufferedAmount = 150;
        paused.client.emit('message', Buffer.from('b'), false);
        expect(paused.client.isPaused).toBe(true);

        now = 1_120;
        paused.host.close(1000);
        expect(paused.client.isPaused).toBe(false);
        expect(paused.ends[0]).toMatchObject({
            cause: 'host-closed',
            closeCode: 1000,
            backpressurePauses: 2,
            pausedMs: 120,
        });
    });

    it('closes the largest splices descending until total buffered bytes fit', () => {
        const small = splice();
        const medium = splice();
        const large = splice();
        small.host.bufferedAmount = 100;
        medium.host.bufferedAmount = 400;
        large.host.bufferedAmount = 600;

        closeOverBudgetSplices(() => [small.instance, medium.instance, large.instance], 200);
        expect(large.client.closedWith?.code).toBe(relayCloseCodes.capacity);
        expect(medium.client.closedWith?.code).toBe(relayCloseCodes.capacity);
        expect(small.client.closedWith).toBeUndefined();
    });

    it('mirrors application close codes and maps transport failures to peer-gone', () => {
        const kept = splice();
        kept.client.close(4001, Buffer.from('bye'));
        expect(kept.host.closedWith).toEqual({ code: 4001, reason: Buffer.from('bye') });

        const normal = splice();
        normal.host.close(1000);
        expect(normal.client.closedWith?.code).toBe(1000);

        const vanished = splice();
        vanished.host.close(1006);
        expect(vanished.client.closedWith?.code).toBe(relayCloseCodes['peer-gone']);
        expect(vanished.ends[0]?.cause).toBe('host-closed');
    });

    it('closes the splice with peer-gone when forwarding reports a send error', () => {
        const { client, host, ends } = splice();
        host.send = (_data, _options, callback) => {
            callback?.(new Error('socket write failed'));
        };
        client.emit('message', Buffer.from('boom'), false);
        expect(client.closedWith?.code).toBe(relayCloseCodes['peer-gone']);
        expect(host.closedWith?.code).toBe(relayCloseCodes['peer-gone']);
        expect(ends[0]?.cause).toBe('peer-gone');
    });
});
