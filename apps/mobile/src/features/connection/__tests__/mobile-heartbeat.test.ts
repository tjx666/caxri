import { describe, expect, it, vi } from 'vitest';

import { MobileHeartbeat } from '../mobile-heartbeat';

describe('mobile heartbeat', () => {
    it('sends one nonce at a time and accepts only the matching acknowledgement', () => {
        vi.useFakeTimers();
        try {
            const send = vi.fn();
            const onTimeout = vi.fn();
            const heartbeat = new MobileHeartbeat({
                randomBytes: (size) => new Uint8Array(size).fill(1),
                send,
                onTimeout,
            });
            heartbeat.start();
            vi.advanceTimersByTime(3_000);
            expect(send).toHaveBeenCalledExactlyOnceWith({
                type: 'heartbeat',
                nonce: '01'.repeat(16),
            });
            expect(() => heartbeat.acknowledge('02'.repeat(16))).toThrow('nonce');
            heartbeat.acknowledge('01'.repeat(16));
            vi.advanceTimersByTime(5_000);
            expect(onTimeout).not.toHaveBeenCalled();
            heartbeat.stop();
            expect(() => heartbeat.acknowledge('01'.repeat(16))).not.toThrow();
        } finally {
            vi.useRealTimers();
        }
    });

    it('ignores a late acknowledgement for a heartbeat sent before a background pause', () => {
        vi.useFakeTimers();
        try {
            let fill = 0;
            const send = vi.fn();
            const onTimeout = vi.fn();
            const heartbeat = new MobileHeartbeat({
                randomBytes: (size) => new Uint8Array(size).fill((fill += 1)),
                send,
                onTimeout,
            });
            heartbeat.start();
            vi.advanceTimersByTime(3_000);
            heartbeat.stop();
            heartbeat.start();
            vi.advanceTimersByTime(3_000);
            expect(send).toHaveBeenLastCalledWith({ type: 'heartbeat', nonce: '02'.repeat(16) });
            // A Server that stalled answers the heartbeat from before the pause after the new one went out.
            expect(() => heartbeat.acknowledge('01'.repeat(16))).not.toThrow();
            expect(() => heartbeat.acknowledge('03'.repeat(16))).toThrow('nonce');
            heartbeat.acknowledge('02'.repeat(16));
            vi.advanceTimersByTime(7_000);
            expect(onTimeout).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('waits eight seconds for an acknowledgement so a stalled computer is not dropped', () => {
        vi.useFakeTimers();
        try {
            const onTimeout = vi.fn();
            const heartbeat = new MobileHeartbeat({
                randomBytes: (size) => new Uint8Array(size).fill(4),
                send: vi.fn(),
                onTimeout,
            });
            heartbeat.start();
            vi.advanceTimersByTime(3_000 + 7_999);
            expect(onTimeout).not.toHaveBeenCalled();
            vi.advanceTimersByTime(1);
            expect(onTimeout).toHaveBeenCalledOnce();
            heartbeat.stop();
        } finally {
            vi.useRealTimers();
        }
    });

    it('times out a missing acknowledgement and cleans up timers in background', () => {
        vi.useFakeTimers();
        try {
            const send = vi.fn();
            const onTimeout = vi.fn();
            const heartbeat = new MobileHeartbeat({
                randomBytes: (size) => new Uint8Array(size).fill(3),
                send,
                onTimeout,
            });
            heartbeat.start();
            vi.advanceTimersByTime(3_000);
            vi.advanceTimersByTime(8_000);
            expect(onTimeout).toHaveBeenCalledOnce();
            heartbeat.stop();
            vi.advanceTimersByTime(20_000);
            expect(send).toHaveBeenCalledOnce();
            expect(onTimeout).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('probes with a lightweight heartbeat and ignores late acknowledgements after timeout', async () => {
        vi.useFakeTimers();
        try {
            let fill = 0;
            const send = vi.fn();
            const onTimeout = vi.fn();
            const onRtt = vi.fn();
            const onProbeTimeout = vi.fn();
            const heartbeat = new MobileHeartbeat({
                randomBytes: (size) => new Uint8Array(size).fill((fill += 1)),
                send,
                onTimeout,
                onRtt,
                onProbeTimeout,
            });
            const fastProbe = heartbeat.probe(1_500);
            expect(send).toHaveBeenCalledWith({ type: 'heartbeat', nonce: '01'.repeat(16) });
            await vi.advanceTimersByTimeAsync(45);
            heartbeat.acknowledge('01'.repeat(16));
            await expect(fastProbe).resolves.toBe(45);
            expect(onRtt).toHaveBeenCalledWith(45, 'probe');

            const slowProbe = heartbeat.probe(1_500);
            const rejected = expect(slowProbe).rejects.toThrow('foreground probe');
            await vi.advanceTimersByTimeAsync(1_500);
            await rejected;
            expect(onProbeTimeout).toHaveBeenCalledWith('probe');
            // A late answer to the timed-out probe must not raise a protocol error.
            expect(() => heartbeat.acknowledge('02'.repeat(16))).not.toThrow();
            expect(onTimeout).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('remembers multiple abandoned nonces across rapid background pauses', () => {
        vi.useFakeTimers();
        try {
            let fill = 0;
            const heartbeat = new MobileHeartbeat({
                randomBytes: (size) => new Uint8Array(size).fill((fill += 1)),
                send: vi.fn(),
                onTimeout: vi.fn(),
            });
            heartbeat.start();
            vi.advanceTimersByTime(3_000);
            heartbeat.stop();
            heartbeat.start();
            vi.advanceTimersByTime(3_000);
            heartbeat.stop();
            heartbeat.start();
            vi.advanceTimersByTime(3_000);
            expect(() => heartbeat.acknowledge('01'.repeat(16))).not.toThrow();
            expect(() => heartbeat.acknowledge('02'.repeat(16))).not.toThrow();
            heartbeat.acknowledge('03'.repeat(16));
            heartbeat.stop();
        } finally {
            vi.useRealTimers();
        }
    });

    it('defers heartbeat-ack timeout while inbound frames arrive, up to twice ackDeadlineMs, while continuing 3s outbound heartbeats', () => {
        vi.useFakeTimers();
        try {
            let fill = 0;
            const onTimeout = vi.fn();
            const send = vi.fn();
            const heartbeat = new MobileHeartbeat({
                ackDeadlineMs: 12_000,
                randomBytes: (size) => new Uint8Array(size).fill((fill += 1)),
                send,
                onTimeout,
            });
            heartbeat.start();
            vi.advanceTimersByTime(3_000);
            expect(send).toHaveBeenCalledOnce();
            // t=11s: inbound frame extends the 12s deadline (t=15s) to t=23s and lets 3s renewal ticks keep firing.
            vi.advanceTimersByTime(8_000);
            heartbeat.noteInboundActivity();
            vi.advanceTimersByTime(4_000);
            expect(onTimeout).not.toHaveBeenCalled();
            expect(send.mock.calls.length).toBeGreaterThanOrEqual(2);
            // t=22s: another inbound frame pushes expiry to the 2x cap (t=27s).
            vi.advanceTimersByTime(7_000);
            heartbeat.noteInboundActivity();
            vi.advanceTimersByTime(4_999);
            expect(onTimeout).not.toHaveBeenCalled();
            const sendsBeforeExpiry = send.mock.calls.length;
            expect(sendsBeforeExpiry).toBeGreaterThanOrEqual(5);
            vi.advanceTimersByTime(1);
            expect(onTimeout).toHaveBeenCalledOnce();
            heartbeat.stop();
        } finally {
            vi.useRealTimers();
        }
    });

    it('clears the deferred stall timer when a later renewal heartbeat is acknowledged and ignores the abandoned first nonce', () => {
        vi.useFakeTimers();
        try {
            let fill = 0;
            const onTimeout = vi.fn();
            const send = vi.fn();
            const heartbeat = new MobileHeartbeat({
                ackDeadlineMs: 8_000,
                randomBytes: (size) => new Uint8Array(size).fill((fill += 1)),
                send,
                onTimeout,
            });
            heartbeat.start();
            vi.advanceTimersByTime(3_000);
            expect(send).toHaveBeenNthCalledWith(1, { type: 'heartbeat', nonce: '01'.repeat(16) });
            heartbeat.noteInboundActivity();
            vi.advanceTimersByTime(3_000);
            expect(send).toHaveBeenNthCalledWith(2, { type: 'heartbeat', nonce: '02'.repeat(16) });
            heartbeat.acknowledge('02'.repeat(16));
            // The first dropped/delayed nonce is now remembered as abandoned, so a late answer does not throw.
            expect(() => heartbeat.acknowledge('01'.repeat(16))).not.toThrow();
            // Advance past the original first nonce's 8s deadline (t=11s) and confirm it no longer times out;
            // at t=9s the next heartbeat ('03') went out, so advance another 6s after acknowledging it.
            vi.advanceTimersByTime(6_000);
            expect(onTimeout).not.toHaveBeenCalled();
            heartbeat.acknowledge('03'.repeat(16));
            vi.advanceTimersByTime(6_000);
            expect(onTimeout).not.toHaveBeenCalled();
            heartbeat.stop();
        } finally {
            vi.useRealTimers();
        }
    });
});
