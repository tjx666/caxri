import type { MobileClientPayload } from '@caxri/mobile-transport';
import { encodeHex } from '@caxri/mobile-transport';

const HEARTBEAT_INTERVAL_MS = 3_000;
/**
 * Long enough to outlast a computer whose Server is starved of CPU for a few seconds; Orca's mobile client waits 8 s
 * for its liveness probe too. A dead path is still caught within about 11 s, and a wake or network change probes
 * sooner.
 */
const HEARTBEAT_ACK_DEADLINE_MS = 8_000;

const MAXIMUM_ABANDONED_NONCES = 8;

interface PendingProbe {
    reject: (error: Error) => void;
    resolve: (rttMs: number) => void;
    sentAt: number;
    timeout: ReturnType<typeof setTimeout>;
}

/**
 * Application heartbeat is paused in background; the Server may close the idle socket.
 */
export class MobileHeartbeat {
    readonly #now: () => number;
    readonly #onProbeTimeout?: (source: 'heartbeat' | 'probe') => void;
    readonly #onRtt?: (rttMs: number, source: 'heartbeat' | 'probe') => void;
    readonly #onTimeout: () => void;
    readonly #randomBytes: (size: number) => Uint8Array;
    readonly #send: (payload: MobileClientPayload) => void;
    #interval?: ReturnType<typeof setInterval>;
    #pending?: { nonce: string; sentAt: number; timeout: ReturnType<typeof setTimeout> };
    readonly #probes = new Map<string, PendingProbe>();
    /**
     * Unacknowledged nonces abandoned by background pauses or timed-out probes. A stalled Server or high-RTT Relay may
     * still answer them later; those late answers are stale, not protocol violations.
     */
    readonly #abandonedNonces = new Set<string>();

    constructor(input: {
        now?: () => number;
        onProbeTimeout?: (source: 'heartbeat' | 'probe') => void;
        onRtt?: (rttMs: number, source: 'heartbeat' | 'probe') => void;
        onTimeout: () => void;
        randomBytes: (size: number) => Uint8Array;
        send: (payload: MobileClientPayload) => void;
    }) {
        this.#now = input.now ?? Date.now;
        this.#onProbeTimeout = input.onProbeTimeout;
        this.#onRtt = input.onRtt;
        this.#onTimeout = input.onTimeout;
        this.#randomBytes = input.randomBytes;
        this.#send = input.send;
    }

    #rememberAbandoned(nonce: string): void {
        this.#abandonedNonces.add(nonce);
        if (this.#abandonedNonces.size <= MAXIMUM_ABANDONED_NONCES) return;
        const oldest = this.#abandonedNonces.values().next().value;
        if (oldest) this.#abandonedNonces.delete(oldest);
    }

    start(): void {
        if (this.#interval !== undefined) return;
        this.#interval = setInterval(() => {
            if (this.#pending) return;
            const nonce = encodeHex(this.#randomBytes(16));
            try {
                this.#send({ type: 'heartbeat', nonce });
            } catch {
                this.stop();
                this.#onTimeout();
                return;
            }
            const timeout = setTimeout(() => {
                if (this.#pending?.nonce !== nonce) return;
                this.#onProbeTimeout?.('heartbeat');
                this.stop();
                this.#onTimeout();
            }, HEARTBEAT_ACK_DEADLINE_MS);
            this.#pending = { nonce, sentAt: this.#now(), timeout };
        }, HEARTBEAT_INTERVAL_MS);
    }

    /**
     * Sends a lightweight one-shot heartbeat probe and waits for its acknowledgement without touching Server Core
     * domain queries or closing the connection on timeout.
     */
    probe(timeoutMs: number): Promise<number> {
        const nonce = encodeHex(this.#randomBytes(16));
        const sentAt = this.#now();
        return new Promise<number>((resolve, reject) => {
            const timeout = setTimeout(() => {
                if (!this.#probes.delete(nonce)) return;
                this.#rememberAbandoned(nonce);
                this.#onProbeTimeout?.('probe');
                reject(new Error('Caxri did not respond to the foreground probe.'));
            }, timeoutMs);
            this.#probes.set(nonce, { reject, resolve, sentAt, timeout });
            try {
                this.#send({ type: 'heartbeat', nonce });
            } catch (error) {
                clearTimeout(timeout);
                this.#probes.delete(nonce);
                reject(error instanceof Error ? error : new Error('The Caxri connection closed.'));
            }
        });
    }

    acknowledge(nonce: string): void {
        const probe = this.#probes.get(nonce);
        if (probe) {
            const rttMs = Math.max(0, Math.round(this.#now() - probe.sentAt));
            this.#probes.delete(nonce);
            clearTimeout(probe.timeout);
            this.#onRtt?.(rttMs, 'probe');
            probe.resolve(rttMs);
            return;
        }
        if (this.#abandonedNonces.delete(nonce)) return;
        if (!this.#pending) return;
        if (this.#pending.nonce !== nonce)
            throw new Error('Caxri returned an unexpected heartbeat nonce.');
        const rttMs = Math.max(0, Math.round(this.#now() - this.#pending.sentAt));
        clearTimeout(this.#pending.timeout);
        this.#pending = undefined;
        this.#onRtt?.(rttMs, 'heartbeat');
    }

    stop(): void {
        if (this.#interval !== undefined) clearInterval(this.#interval);
        this.#interval = undefined;
        if (this.#pending) {
            clearTimeout(this.#pending.timeout);
            this.#rememberAbandoned(this.#pending.nonce);
        }
        this.#pending = undefined;
        for (const [nonce, probe] of this.#probes) {
            clearTimeout(probe.timeout);
            this.#rememberAbandoned(nonce);
            probe.reject(new Error('The Caxri connection closed.'));
        }
        this.#probes.clear();
    }
}
