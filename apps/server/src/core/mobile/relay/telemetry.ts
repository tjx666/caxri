import { Buffer } from 'node:buffer';

import type { RelayGrant } from '@caxri/mobile-transport';
import type {
    MobileConnectionSpeedTestParameters,
    MobileConnectionSpeedTestResult,
    MobileRelayFailure,
} from '@caxri/protocol';
import type WebSocket from 'ws';

/**
 * Enables low-latency TCP writes and OS-level keepalive probes on outbound Relay client sockets so half-open NAT drops
 * are surfaced before long idle windows expire.
 */
export function tuneRelayClientSocket(socket: WebSocket): void {
    const raw = (
        socket as unknown as {
            _socket?: {
                setNoDelay?: (isNoDelay?: boolean) => unknown;
                setKeepAlive?: (isEnabled?: boolean, initialDelay?: number) => unknown;
            };
        }
    )._socket;
    raw?.setNoDelay?.(true);
    raw?.setKeepAlive?.(true, 15_000);
}

export type RelayConnectorState = 'connecting' | 'offline' | 'online' | 'stopped';

/**
 * Why the Relay registration changed state. Closed so a log reader can count outcomes without parsing text.
 */
export type RelayStateCause =
    | 'closed-by-relay'
    | 'disabled'
    | 'heartbeat-timeout'
    | 'network-error'
    | 'protocol-error'
    | 'registered'
    | 'registration-rejected'
    | 'registration-timeout'
    | 'started';

/**
 * The subset of state causes that mean the registration was lost or refused; `MobileRelayFailure` is its wire form.
 */
export type RelayFailure = MobileRelayFailure & RelayStateCause;

export type RelayDialFailure = 'accept-rejected' | 'capacity' | 'dial-failed' | 'standby-failed';

export interface RelayConnectorTiming {
    initialBackoffMs: number;
    maxBackoffMs: number;
    /**
     * A registration that survives this long resets the backoff, so one flap after hours online retries quickly.
     */
    stableAfterMs: number;
    pingIntervalMs: number;
    pongTimeoutMs: number;
    /**
     * Bound for the host-data dial-back; the Relay itself gives up on a waiting phone after its own ticket timeout.
     */
    dialTimeoutMs: number;
    /**
     * Bound for a control socket to reach `host-registered`, counted from socket creation. Protocol pings keep the
     * heartbeat satisfied, so a Relay that upgrades and then stays silent would otherwise leave `connecting` forever.
     */
    registrationTimeoutMs: number;
}

export const defaultRelayConnectorTiming: RelayConnectorTiming = {
    initialBackoffMs: 1_000,
    maxBackoffMs: 30_000,
    stableAfterMs: 30_000,
    pingIntervalMs: 20_000,
    pongTimeoutMs: 45_000,
    dialTimeoutMs: 10_000,
    registrationTimeoutMs: 15_000,
};

export const grantList = (grants: Map<string, number | undefined>): RelayGrant[] =>
    [...grants].map(([keyHash, expiresAt]) => ({
        keyHash,
        ...(expiresAt !== undefined && { expiresAt }),
    }));

const PROBE_PING_COOLDOWN_MS = 4_000;

export interface RelayTelemetrySnapshot {
    pingRttMs?: number;
    pingSampledAt?: number;
    standbyReady: boolean;
    connectedSince?: number;
    reconnectCount: number;
}

/**
 * Exponential backoff with ±50% jitter above half the ceiling, shared by the Relay control and standby reconnect loops.
 */
export function computeJitteredBackoff(
    attempt: number,
    initialMs: number,
    maxMs: number,
    random: () => number,
): number {
    const ceiling = Math.min(maxMs, initialMs * 2 ** Math.min(Math.max(0, attempt - 1), 16));
    return Math.round(ceiling * (0.5 + random() * 0.5));
}

/**
 * Tracks Relay control-socket health and latency without storing addresses, credentials, or payloads.
 */
export class RelayConnectorTelemetry {
    #connectedSince?: number;
    #hasConnectedOnce = false;
    #pingInFlightAt?: number;
    #pingRttMs?: number;
    #pingSampledAt?: number;
    #reconnectCount = 0;
    #standbyReady = false;

    markOnline(now: number): void {
        if (this.#hasConnectedOnce) this.#reconnectCount += 1;
        this.#hasConnectedOnce = true;
        this.#connectedSince = now;
    }

    markOffline(): void {
        this.#connectedSince = undefined;
        this.#pingInFlightAt = undefined;
        this.#standbyReady = false;
    }

    setStandbyReady(isReady: boolean): void {
        this.#standbyReady = isReady;
    }

    markPingSent(now: number): void {
        this.#pingInFlightAt = now;
    }

    recordPong(now: number): void {
        if (this.#pingInFlightAt === undefined) {
            return;
        }

        this.#pingRttMs = Math.max(0, Math.round(now - this.#pingInFlightAt));
        this.#pingSampledAt = now;
        this.#pingInFlightAt = undefined;
    }

    /**
     * Avoids stacking pings when the Diagnostics screen polls faster than the regular heartbeat interval.
     */
    shouldProbePing(now: number): boolean {
        if (this.#pingInFlightAt !== undefined && now - this.#pingInFlightAt < 10_000) return false;
        if (this.#pingSampledAt !== undefined && now - this.#pingSampledAt < PROBE_PING_COOLDOWN_MS)
            return false;
        return true;
    }

    snapshot(): RelayTelemetrySnapshot {
        return {
            ...(this.#pingRttMs !== undefined && { pingRttMs: this.#pingRttMs }),
            ...(this.#pingSampledAt !== undefined && { pingSampledAt: this.#pingSampledAt }),
            standbyReady: this.#standbyReady,
            ...(this.#connectedSince !== undefined && { connectedSince: this.#connectedSince }),
            reconnectCount: this.#reconnectCount,
        };
    }
}

/**
 * Pure server-side handler for `mobile.connection.speedTest`; returns an ASCII payload sized by `responseBytes` for
 * download probes and counts received UTF-8 bytes for upload probes.
 */
export function handleMobileSpeedTest(
    parameters: MobileConnectionSpeedTestParameters,
    now: () => number = Date.now,
): MobileConnectionSpeedTestResult {
    const receivedBytes = parameters.payload ? Buffer.byteLength(parameters.payload, 'utf8') : 0;
    const responseBytes = parameters.mode === 'download' ? (parameters.responseBytes ?? 0) : 0;
    return {
        serverTime: now(),
        receivedBytes,
        ...(responseBytes > 0 && { payload: 'x'.repeat(responseBytes) }),
    };
}
