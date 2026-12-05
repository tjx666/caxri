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
    resolve: () => void;
    timeout: ReturnType<typeof setTimeout>;
}

/**
 * Application heartbeat is paused in background; the Server may close the idle socket.
 */
export class MobileHeartbeat {
    readonly #onTimeout: () => void;
    readonly #randomBytes: (size: number) => Uint8Array;
    readonly #send: (payload: MobileClientPayload) => void;
    #interval?: ReturnType<typeof setInterval>;
    #pending?: { nonce: string; timeout: ReturnType<typeof setTimeout> };
    readonly #probes = new Map<string, PendingProbe>();
    /**
     * Unacknowledged nonces abandoned by background pauses or timed-out probes. A stalled Server or high-RTT Relay may
     * still answer them later; those late answers are stale, not protocol violations.
     */
    readonly #abandonedNonces = new Set<string>();

    constructor(input: {
        onTimeout: () => void;
        randomBytes: (size: number) => Uint8Array;
        send: (payload: MobileClientPayload) => void;
    }) {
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
                this.stop();
                this.#onTimeout();
            }, HEARTBEAT_ACK_DEADLINE_MS);
            this.#pending = { nonce, timeout };
        }, HEARTBEAT_INTERVAL_MS);
    }

    /**
     * Sends a lightweight one-shot heartbeat probe and waits for its acknowledgement without touching Server Core
     * domain queries or closing the connection on timeout.
     */
    probe(timeoutMs: number): Promise<void> {
        const nonce = encodeHex(this.#randomBytes(16));
        return new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => {
                if (!this.#probes.delete(nonce)) return;
                this.#rememberAbandoned(nonce);
                reject(new Error('Caxri did not respond to the foreground probe.'));
            }, timeoutMs);
            this.#probes.set(nonce, { reject, resolve, timeout });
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
            this.#probes.delete(nonce);
            clearTimeout(probe.timeout);
            probe.resolve();
            return;
        }
        if (this.#abandonedNonces.delete(nonce)) return;
        if (!this.#pending) return;
        if (this.#pending.nonce !== nonce)
            throw new Error('Caxri returned an unexpected heartbeat nonce.');
        clearTimeout(this.#pending.timeout);
        this.#pending = undefined;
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
