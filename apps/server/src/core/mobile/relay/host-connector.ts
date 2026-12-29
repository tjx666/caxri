import type { RelayCloseReason, RelayGrant } from '@caxri/mobile-transport';
import {
    decodeHex,
    encodeHex,
    MOBILE_GATEWAY_MAX_WIRE_BYTES,
    RELAY_CHALLENGE_BYTES,
    RELAY_MAX_GRANTS,
    RELAY_PROTOCOL_VERSION,
    relayChallengeSchema,
    relayCloseReasonOf,
    relayEndpoint,
    relayHostAcceptSchema,
    relayHostControlSchema,
    relayHostIdForPublicKey,
    relayHostPublicKey,
    relayHostRegisteredSchema,
    relayHostRegisterSchema,
    relayPaths,
    signRelayHostChallenge,
} from '@caxri/mobile-transport';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';
import WebSocket from 'ws';

import { messageText } from '../gateway/socket-message';
import { attachStandbySocketLifecycle } from './standby-socket';
import type {
    RelayConnectorState,
    RelayConnectorTiming,
    RelayDialFailure,
    RelayFailure,
    RelayStateCause,
} from './telemetry';
import {
    computeJitteredBackoff,
    defaultRelayConnectorTiming,
    grantList,
    RelayConnectorTelemetry,
    tuneRelayClientSocket,
} from './telemetry';

export type {
    RelayConnectorState,
    RelayConnectorTiming,
    RelayDialFailure,
    RelayFailure,
    RelayStateCause,
};

export interface RelayHostConnectorOptions {
    url: string;
    secretKey: Uint8Array;
    grants: () => RelayGrant[];
    /**
     * Whether the gateway can take another connection; checked before dialing back so a full gateway refuses early.
     */
    canAccept: () => boolean;
    /**
     * Receives each phone's host-data socket synchronously, so the gateway's listeners are attached before the first
     * phone frame can arrive. `dialMs` is how long a dial-back took since `relay-incoming`, and 0 for a parked standby
     * socket the Relay spliced without one.
     */
    onConnection: (socket: WebSocket, dialMs: number) => void;
    logger?: Pick<StructuredLogger, 'write'>;
    now?: () => number;
    random?: () => number;
    timing?: Partial<RelayConnectorTiming>;
    /**
     * Test seam; production dials with `ws`.
     */
    createWebSocket?: (url: string) => WebSocket;
}

const wireOptions = { maxPayload: MOBILE_GATEWAY_MAX_WIRE_BYTES, perMessageDeflate: false };

/**
 * Keeps one outbound control registration with a Caxri Relay and dials back for each phone the Relay admits. The Relay
 * never sees the gateway handshake: a dialed-back socket enters the same encrypted pipeline as a LAN socket.
 *
 * Lifecycle: `start()` connects and reconnects with jittered exponential backoff until `stop()`. Grants are sent in
 * full with every registration and as diffs while registered, so a Relay restart converges without extra state.
 */
/* eslint-disable unicorn/consistent-class-member-order -- The public lifecycle API stays together before internals. */
export class RelayHostConnector {
    readonly #options: RelayHostConnectorOptions;
    readonly #publicKey: Uint8Array;
    readonly #timing: RelayConnectorTiming;
    readonly #now: () => number;
    readonly #random: () => number;
    readonly #scheme: 'ws' | 'wss';
    #attempt = 0;
    #control?: WebSocket;
    #controlProbeTimer?: ReturnType<typeof setTimeout>;
    #failControl?: (cause: RelayFailure) => void;
    #isStarted = false;
    #lastFailure?: RelayFailure;
    #lastPongAt = 0;
    #pingTimer?: ReturnType<typeof setInterval>;
    #reconnectTimer?: ReturnType<typeof setTimeout>;
    #registrationTimer?: ReturnType<typeof setTimeout>;
    #registeredAt?: number;
    #sentGrants = new Map<string, number | undefined>();
    #stableTimer?: ReturnType<typeof setTimeout>;
    #cleanupStandby?: () => void;
    #standby?: WebSocket;
    #standbyAttempt = 0;
    #standbyTicket?: string;
    #standbyTimer?: ReturnType<typeof setTimeout>;
    #state: RelayConnectorState = 'stopped';
    readonly #telemetry = new RelayConnectorTelemetry();
    readonly hostId: string;

    constructor(options: RelayHostConnectorOptions) {
        this.#options = options;
        this.#publicKey = relayHostPublicKey(options.secretKey);
        this.hostId = relayHostIdForPublicKey(this.#publicKey);
        this.#timing = { ...defaultRelayConnectorTiming, ...options.timing };
        this.#now = options.now ?? Date.now;
        this.#random = options.random ?? Math.random;
        this.#scheme = new URL(options.url).protocol === 'wss:' ? 'wss' : 'ws';
    }

    get state(): RelayConnectorState {
        return this.#state;
    }

    /**
     * Why the registration last went offline; cleared once a registration succeeds.
     */
    get lastFailure(): RelayFailure | undefined {
        return this.#lastFailure;
    }

    get telemetry() {
        return this.#telemetry.snapshot();
    }

    probePing(): void {
        const control = this.#control;
        const now = this.#now();
        if (
            !control ||
            this.#state !== 'online' ||
            control.readyState !== WebSocket.OPEN ||
            !this.#telemetry.shouldProbePing(now)
        )
            return;
        this.#telemetry.markPingSent(now);
        control.ping();
    }

    start(): void {
        if (this.#isStarted) return;
        this.#isStarted = true;
        this.#connect('started');
    }

    stop(): void {
        if (!this.#isStarted) return;
        this.#isStarted = false;
        clearTimeout(this.#reconnectTimer);
        this.#teardownControl();
        this.#transition('stopped', 'disabled');
    }

    /**
     * Sends the difference between the current grants and the last set the Relay acknowledged by registration.
     */
    syncGrants(): void {
        if (this.#state !== 'online' || !this.#control) return;
        const next = this.#currentGrants();
        const add: RelayGrant[] = [];
        const remove: string[] = [];
        for (const [keyHash, expiresAt] of next)
            if (!this.#sentGrants.has(keyHash) || this.#sentGrants.get(keyHash) !== expiresAt)
                add.push({ keyHash, ...(expiresAt !== undefined && { expiresAt }) });
        const now = this.#now();
        // The Relay prunes expired grants itself without cutting their splices; an explicit remove would cut them.
        for (const [keyHash, expiresAt] of this.#sentGrants)
            if (!next.has(keyHash) && (expiresAt === undefined || expiresAt > now))
                remove.push(keyHash);
        if (add.length === 0 && remove.length === 0) return;
        this.#sentGrants = next;
        this.#send(this.#control, { type: 'grant-update', add, remove });
    }

    #currentGrants(): Map<string, number | undefined> {
        const now = this.#now();
        const grants = new Map<string, number | undefined>();
        for (const grant of this.#options.grants()) {
            if (grants.size >= RELAY_MAX_GRANTS) break;
            if (grant.expiresAt !== undefined && grant.expiresAt <= now) continue;
            grants.set(grant.keyHash, grant.expiresAt);
        }
        return grants;
    }

    #createSocket(url: string, handshakeTimeout: number): WebSocket {
        return (
            this.#options.createWebSocket?.(url) ??
            new WebSocket(url, { ...wireOptions, handshakeTimeout })
        );
    }

    #connect(cause: RelayStateCause): void {
        if (!this.#isStarted) return;
        this.#transition('connecting', cause);
        const control = this.#createSocket(
            relayEndpoint(this.#options.url, relayPaths.host),
            this.#timing.registrationTimeoutMs,
        );
        this.#control = control;
        let challenge: Uint8Array | undefined;
        let closeCause: RelayFailure | undefined;
        const fail = (reason: RelayFailure): void => {
            closeCause ??= reason;
            control.terminate();
        };
        control.on('error', () => {
            closeCause ??= 'network-error';
        });
        this.#failControl = fail;
        const markControlAlive = (isPong = false): void => {
            const now = this.#now();
            this.#lastPongAt = now;
            if (isPong) this.#telemetry.recordPong(now);
            clearTimeout(this.#controlProbeTimer);
            this.#controlProbeTimer = undefined;
        };
        control.once('open', () => tuneRelayClientSocket(control));
        control.on('pong', () => markControlAlive(true));
        control.on('ping', () => markControlAlive());
        control.on('message', (data, isBinary) => {
            if (this.#control !== control) return;
            markControlAlive();
            try {
                if (isBinary) throw new Error('Relay control frames are text');
                const raw = JSON.parse(messageText(data)) as unknown;
                if (!challenge) {
                    const parsed = relayChallengeSchema.parse(raw);
                    challenge = decodeHex(parsed.nonce, RELAY_CHALLENGE_BYTES);
                    const grants = this.#currentGrants();
                    const signature = signRelayHostChallenge(this.#options.secretKey, challenge);
                    this.#send(
                        control,
                        relayHostRegisterSchema.parse({
                            type: 'host-register',
                            version: RELAY_PROTOCOL_VERSION,
                            publicKey: encodeHex(this.#publicKey),
                            signature: encodeHex(signature),
                            grants: grantList(grants),
                            standby: true,
                        }),
                    );
                    this.#sentGrants = grants;
                    return;
                }
                if (this.#state !== 'online') {
                    const registered = relayHostRegisteredSchema.parse(raw);
                    if (registered.hostId !== this.hostId)
                        throw new Error('Relay confirmed another host identity');
                    this.#onRegistered(control);
                    return;
                }
                const frame = relayHostControlSchema.parse(raw);
                if (frame.type === 'relay-incoming') this.#dialBack(frame);
                else {
                    this.#standbyTicket = frame.ticket;
                    this.#parkStandby();
                }
            } catch {
                fail('protocol-error');
            }
        });
        control.on('close', (code) => {
            if (this.#control !== control) return;
            const relayReason = relayCloseReasonOf(code);
            const cause: RelayFailure =
                closeCause ??
                (relayReason === 'unauthorized'
                    ? 'registration-rejected'
                    : relayReason
                      ? 'closed-by-relay'
                      : 'network-error');
            this.#teardownControl();
            this.#scheduleReconnect(cause, relayReason);
        });
        this.#heartbeat(control, () => fail('heartbeat-timeout'));
        clearTimeout(this.#registrationTimer);
        this.#registrationTimer = setTimeout(
            () => fail('registration-timeout'),
            this.#timing.registrationTimeoutMs,
        );
        this.#registrationTimer.unref();
    }

    #onRegistered(control: WebSocket): void {
        clearTimeout(this.#registrationTimer);
        this.#registeredAt = this.#now();
        this.#lastFailure = undefined;
        this.#telemetry.markOnline(this.#registeredAt);
        this.#transition('online', 'registered');
        clearTimeout(this.#stableTimer);
        this.#stableTimer = setTimeout(() => {
            if (this.#control === control) this.#attempt = 0;
        }, this.#timing.stableAfterMs);
        this.#stableTimer.unref();
        // Grants may have changed between the registration frame and its acknowledgement.
        this.syncGrants();
    }

    #heartbeat(control: WebSocket, onTimeout: () => void): void {
        clearInterval(this.#pingTimer);
        this.#lastPongAt = this.#now();
        let lastTickAt = this.#lastPongAt;
        const sleepJumpMs =
            this.#timing.pingIntervalMs +
            Math.max(5_000, Math.floor(this.#timing.pingIntervalMs / 2));
        this.#pingTimer = setInterval(() => {
            if (this.#control !== control) return;
            const now = this.#now();
            const elapsed = now - lastTickAt;
            lastTickAt = now;
            if (now - this.#lastPongAt > this.#timing.pongTimeoutMs) {
                onTimeout();
                return;
            }
            if (elapsed > sleepJumpMs) {
                // Wall clock jumped past sleep; probe now instead of waiting for pongTimeoutMs.
                this.#probeControlOnStandbyDrop();
                return;
            }
            if (control.readyState === WebSocket.OPEN) {
                this.#telemetry.markPingSent(now);
                control.ping();
            }
        }, this.#timing.pingIntervalMs);
        this.#pingTimer.unref();
    }

    #dialBack(incoming: { connectionId: string; ticket: string }): void {
        if (!this.#options.canAccept()) {
            this.#dialFailed('capacity');
            return;
        }
        const startedAt = this.#now();
        const socket = this.#createSocket(
            relayEndpoint(this.#options.url, relayPaths.hostData),
            this.#timing.dialTimeoutMs,
        );
        let isHandedOff = false;
        const timeout = setTimeout(() => {
            if (isHandedOff) return;
            this.#dialFailed('dial-failed');
            socket.terminate();
        }, this.#timing.dialTimeoutMs);
        timeout.unref();
        socket.once('error', () => {
            if (isHandedOff) return;
            clearTimeout(timeout);
            this.#dialFailed('dial-failed');
        });
        socket.once('close', (code) => {
            if (isHandedOff) return;
            clearTimeout(timeout);
            this.#dialFailed(relayCloseReasonOf(code) ? 'accept-rejected' : 'dial-failed');
        });
        socket.once('open', () => {
            clearTimeout(timeout);
            tuneRelayClientSocket(socket);
            if (!this.#isStarted || !this.#options.canAccept()) {
                isHandedOff = true;
                socket.close();
                this.#dialFailed('capacity');
                return;
            }
            socket.send(
                JSON.stringify(
                    relayHostAcceptSchema.parse({
                        type: 'host-accept',
                        version: RELAY_PROTOCOL_VERSION,
                        hostId: this.hostId,
                        connectionId: incoming.connectionId,
                        ticket: incoming.ticket,
                    }),
                ),
            );
            isHandedOff = true;
            socket.removeAllListeners('error');
            socket.removeAllListeners('close');
            this.#options.onConnection(socket, this.#now() - startedAt);
        });
    }

    /**
     * Keeps one idle host-data socket parked at the Relay, so the next phone is spliced without a dial-back's TCP and
     * TLS setup. A failed park retries with backoff; a used one is replaced at once.
     */
    #parkStandby(): void {
        if (!this.#isStarted || this.#state !== 'online' || !this.#standbyTicket || this.#standby)
            return;
        const ticket = this.#standbyTicket;
        const socket = this.#createSocket(
            relayEndpoint(this.#options.url, relayPaths.hostData),
            this.#timing.dialTimeoutMs,
        );
        this.#standby = socket;
        this.#cleanupStandby = attachStandbySocketLifecycle({
            hostId: this.hostId,
            ticket,
            socket,
            timing: this.#timing,
            now: this.#now,
            isCurrent: () => this.#standby === socket,
            onStable: () => {
                this.#standbyAttempt = 0;
            },
            onReady: (isReady) => this.#telemetry.setStandbyReady(isReady),
            onSpliced: () => {
                this.#standby = undefined;
                this.#cleanupStandby = undefined;
                this.#standbyAttempt = 0;
                if (this.#options.canAccept()) this.#options.onConnection(socket, 0);
                else {
                    socket.close();
                    this.#dialFailed('capacity');
                }
                this.#parkStandby();
            },
            onClosed: (info) => {
                this.#standby = undefined;
                this.#cleanupStandby = undefined;
                this.#dialFailed('standby-failed', info);
                this.#probeControlOnStandbyDrop();
                this.#scheduleStandby();
            },
            send: (target, payload) => this.#send(target, payload),
        });
    }

    #scheduleStandby(): void {
        if (!this.#isStarted || this.#state !== 'online') return;
        this.#standbyAttempt += 1;
        clearTimeout(this.#standbyTimer);
        this.#standbyTimer = setTimeout(
            () => this.#parkStandby(),
            computeJitteredBackoff(
                this.#standbyAttempt,
                this.#timing.initialBackoffMs,
                this.#timing.maxBackoffMs,
                this.#random,
            ),
        );
        this.#standbyTimer.unref();
    }

    #probeControlOnStandbyDrop(): void {
        const control = this.#control;
        if (
            !control ||
            control.readyState !== WebSocket.OPEN ||
            this.#state !== 'online' ||
            this.#controlProbeTimer
        )
            return;
        // A broken host-to-Relay path often kills the standby socket first; probe control immediately so recovery does
        // not wait for the full 45s regular heartbeat window.
        const probeWindowMs = Math.min(5_000, this.#timing.pongTimeoutMs);
        this.#telemetry.markPingSent(this.#now());
        control.ping();
        this.#controlProbeTimer = setTimeout(() => {
            this.#controlProbeTimer = undefined;
            if (this.#control === control) this.#failControl?.('heartbeat-timeout');
        }, probeWindowMs);
        this.#controlProbeTimer.unref();
    }

    #dialFailed(
        reason: RelayDialFailure,
        extra?: { closeCode?: number; connectedMs?: number },
    ): void {
        this.#options.logger?.write('warn', logEventCatalog.mobileGateway.relayDialFailed, {
            fields: {
                reason,
                ...(extra?.closeCode !== undefined && { closeCode: extra.closeCode }),
                ...(extra?.connectedMs !== undefined && { connectedMs: extra.connectedMs }),
            },
        });
    }

    #send(socket: WebSocket, payload: unknown): void {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
    }

    #teardownControl(): void {
        clearInterval(this.#pingTimer);
        clearTimeout(this.#controlProbeTimer);
        this.#controlProbeTimer = undefined;
        this.#failControl = undefined;
        clearTimeout(this.#registrationTimer);
        clearTimeout(this.#stableTimer);
        clearTimeout(this.#standbyTimer);
        this.#cleanupStandby?.();
        this.#cleanupStandby = undefined;
        const standby = this.#standby;
        this.#standby = undefined;
        this.#standbyTicket = undefined;
        this.#standbyAttempt = 0;
        standby?.terminate();
        const control = this.#control;
        this.#control = undefined;
        this.#sentGrants = new Map();
        this.#telemetry.markOffline();
        if (control && control.readyState !== WebSocket.CLOSED) control.terminate();
    }

    #scheduleReconnect(cause: RelayFailure, relayReason?: RelayCloseReason): void {
        if (!this.#isStarted) return;
        this.#attempt += 1;
        const delay = computeJitteredBackoff(
            this.#attempt,
            this.#timing.initialBackoffMs,
            this.#timing.maxBackoffMs,
            this.#random,
        );
        this.#lastFailure = cause;
        this.#transition('offline', cause, relayReason);
        this.#reconnectTimer = setTimeout(() => this.#connect(cause), delay);
        this.#reconnectTimer.unref();
    }

    #transition(
        state: RelayConnectorState,
        cause: RelayStateCause,
        relayReason?: RelayCloseReason,
    ): void {
        const isLeavingOnline = this.#state === 'online' && state !== 'online';
        const connectedMs =
            isLeavingOnline && this.#registeredAt !== undefined
                ? this.#now() - this.#registeredAt
                : undefined;
        if (isLeavingOnline) this.#registeredAt = undefined;
        this.#state = state;
        this.#options.logger?.write(
            state === 'offline' && cause !== 'closed-by-relay' ? 'warn' : 'info',
            logEventCatalog.mobileGateway.relayState,
            {
                fields: {
                    state,
                    cause,
                    attempt: this.#attempt,
                    scheme: this.#scheme,
                    ...(relayReason !== undefined && { relayReason }),
                    ...(connectedMs !== undefined && { connectedMs }),
                },
            },
        );
    }
}
/* eslint-enable unicorn/consistent-class-member-order */
