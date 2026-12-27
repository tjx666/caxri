/**
 * Opening a gateway socket and running the encrypted handshake, plus the sealed-frame codec an established session
 * uses.
 */
import type {
    HandshakeTranscript,
    MobileConnectTrace,
    MobileSessionKeys,
} from '@caxri/mobile-transport';
import {
    decodeHex,
    decodeSealedFrame,
    deriveMobileSessionKeys,
    encodeHex,
    HANDSHAKE_NONCE_BYTES,
    handshakeConfirmation,
    isHandshakeConfirmationValid,
    MOBILE_TRANSPORT_VERSION,
    mobileClientConfirmationSchema,
    MobileFrameCounter,
    mobilePublicKey,
    MobileReplayGuard,
    mobileServerHelloSchema,
    mobileVersionMismatchSchema,
    openMobilePayloadWith,
    sealMobilePayloadWith,
    X25519_KEY_BYTES,
} from '@caxri/mobile-transport';

import { discardSocket } from './discard-socket';
import type { MobileGatewayRoute, MobileGatewayRouteKind } from './gateway-routes';
import { DIRECT_ROUTE_GRACE_MS, gatewayRoutes, openGatewaySocket } from './gateway-routes';
import type { MobileGatewayRuntime } from './mobile-gateway-client';
import { MobileServerVerificationError, MobileVersionMismatchError } from './mobile-gateway-errors';
import type { SocketReader } from './socket-reader';
import { createSocketReader } from './socket-reader';

export const HANDSHAKE_TIMEOUT_MS = 10_000;

/**
 * Opens one socket to a paired computer over its direct addresses only. Update recovery and direct-route probes use it:
 * neither may travel through the Relay.
 */
export const openSocket = async (
    addresses: string[],
    port: number,
    runtime: MobileGatewayRuntime,
): Promise<WebSocket> =>
    (await openGatewaySocket(gatewayRoutes({ addresses, port }), runtime)).socket;

export interface MobileClientHandshakeTiming {
    graceMs: number;
    openMs: number;
    relayReadyMs?: number;
    handshakeMs: number;
    endpoint?: string;
}

export interface EstablishedSession {
    connectionId: Uint8Array;
    deviceId: string;
    endpoint?: string;
    generation: number;
    handshakeTiming?: MobileClientHandshakeTiming;
    inbound: MobileReplayGuard;
    keys: MobileSessionKeys;
    onBytesReceived?: (bytes: number) => void;
    onBytesSent?: (bytes: number) => void;
    outbound: MobileFrameCounter;
    reader: SocketReader;
    /**
     * The path that won the route race; a Relay session probes for a direct path to move back to.
     */
    route: MobileGatewayRouteKind;
    runtime: MobileGatewayRuntime;
    /**
     * Settles once every frame sent so far reached the socket. Sealing is asynchronous, so frames are written in this
     * order, which is also their counter order, the only order the Server's replay guard accepts.
     */
    sendQueue: Promise<void>;
    socket: WebSocket;
}

export const receiveSealed = async (
    session: EstablishedSession,
    timeoutMs?: number,
): Promise<unknown> => {
    const frame = await session.reader.next(timeoutMs);
    if (!(frame instanceof Uint8Array)) throw new Error('Expected a binary sealed frame.');
    const { ciphertext, counter } = decodeSealedFrame(frame);
    session.inbound.assertAndAdvance(counter);
    const payload = await openMobilePayloadWith(
        session.runtime.frameCipher,
        session.keys.serverToClient,
        {
            connectionId: session.connectionId,
            counter,
            deviceId: session.deviceId,
            direction: 'server-to-client',
        },
        ciphertext,
    );
    session.onBytesReceived?.(frame.byteLength);
    return payload;
};

/**
 * The queue only orders writes; the caller of the failed send owns its rejection.
 */
const settled = async (promise: Promise<void>): Promise<void> => {
    try {
        await promise;
    } catch {
        // Reported to the sender through its own promise.
    }
};

/**
 * Seals `payload` under the next counter and writes it once every earlier frame was written. Rejects when sealing or
 * the write fails; the connection is unusable then, because the Server never accepts a later counter.
 */
export const sendSealed = (session: EstablishedSession, payload: unknown): Promise<void> => {
    const sealed = sealMobilePayloadWith(
        session.runtime.frameCipher,
        session.keys.clientToServer,
        {
            connectionId: session.connectionId,
            counter: session.outbound.take(),
            deviceId: session.deviceId,
            direction: 'client-to-server',
        },
        payload,
    );
    const previous = session.sendQueue;
    const sent = (async () => {
        const [frame] = await Promise.all([sealed, previous]);
        session.socket.send(frame);
        session.onBytesSent?.(frame.byteLength);
    })();
    session.sendQueue = settled(sent);
    return sent;
};

export const establish = async (input: {
    clientHello: Record<string, unknown>;
    clientNonce: Uint8Array;
    /**
     * Precomputed X25519 public key matching `clientSecretKey`, avoiding a second pure-JS scalar multiply on Hermes.
     */
    clientPublicKey?: Uint8Array;
    clientSecretKey: Uint8Array;
    /**
     * How long direct routes race alone before the Relay joins; defaults to the full grace.
     */
    directGraceMs?: number;
    expectedServerId: string;
    mode: 'connect' | 'pair';
    presharedKey: Uint8Array;
    routes: MobileGatewayRoute[];
    runtime: MobileGatewayRuntime;
    signal?: AbortSignal;
}): Promise<EstablishedSession> => {
    const graceMs = input.directGraceMs ?? DIRECT_ROUTE_GRACE_MS;
    const startedAt = Date.now();
    /**
     * A reconnect tells the Server how it got here, so its log can explain a slow reconnect from both ends.
     */
    const hello = (): string => {
        const trace: MobileConnectTrace = { graceMs, openMs: Date.now() - startedAt };
        return JSON.stringify(
            input.mode === 'connect' ? { ...input.clientHello, trace } : input.clientHello,
        );
    };
    // Only a reconnect hello may travel ahead on the Relay: it reserves nothing on the Server, while a pairing hello
    // consumes its pairing code and must reach only the route that wins.
    const opened = await openGatewaySocket(input.routes, input.runtime, graceMs, {
        ...(input.mode === 'connect' && { relayHello: hello }),
        ...(input.signal && { signal: input.signal }),
    });
    const { route, socket } = opened;
    const reader = opened.reader ?? createSocketReader(socket);
    const onAbort = (): void => {
        reader.close();
        discardSocket(socket);
    };
    if (input.signal?.aborted) {
        onAbort();
        throw new Error('The Caxri connection attempt was cancelled.');
    }
    input.signal?.addEventListener('abort', onAbort, { once: true });
    try {
        if (!opened.isHelloSent) socket.send(hello());
        const response = await reader.next(HANDSHAKE_TIMEOUT_MS);
        const mismatch = mobileVersionMismatchSchema.safeParse(response);
        if (mismatch.success) throw new MobileVersionMismatchError(mismatch.data.supportedVersion);
        const challenge = mobileServerHelloSchema.parse(response);
        const transcript: HandshakeTranscript = {
            mode: input.mode,
            serverId: input.expectedServerId,
            principalId: `paired-device:${challenge.deviceId}`,
            connectionId: decodeHex(challenge.connectionId, 16),
            clientPublicKey: input.clientPublicKey ?? mobilePublicKey(input.clientSecretKey),
            serverPublicKey: decodeHex(challenge.serverPublicKey, X25519_KEY_BYTES),
            clientNonce: input.clientNonce,
            serverNonce: decodeHex(challenge.serverNonce, HANDSHAKE_NONCE_BYTES),
        };
        const keys = deriveMobileSessionKeys({
            localSecretKey: input.clientSecretKey,
            peerPublicKey: transcript.serverPublicKey,
            presharedKey: input.presharedKey,
            transcript,
        });
        if (!isHandshakeConfirmationValid(decodeHex(challenge.confirmation, 32), keys, 'server'))
            throw new MobileServerVerificationError();
        if (input.signal?.aborted) throw new Error('The Caxri connection attempt was cancelled.');
        const confirmation = mobileClientConfirmationSchema.parse({
            type: 'confirm',
            version: MOBILE_TRANSPORT_VERSION,
            connectionId: challenge.connectionId,
            confirmation: encodeHex(handshakeConfirmation(keys, 'client')),
        });
        socket.send(JSON.stringify(confirmation));
        input.signal?.removeEventListener('abort', onAbort);
        const handshakeTiming: MobileClientHandshakeTiming = {
            graceMs: opened.directWaitMs ?? 0,
            openMs: opened.socketOpenMs ?? Math.max(0, Date.now() - startedAt),
            ...(opened.relayReadyMs !== undefined && { relayReadyMs: opened.relayReadyMs }),
            handshakeMs: Math.max(0, Date.now() - startedAt),
            ...(opened.endpoint && { endpoint: opened.endpoint }),
        };
        return {
            connectionId: transcript.connectionId,
            deviceId: challenge.deviceId,
            ...(opened.endpoint && { endpoint: opened.endpoint }),
            generation: challenge.generation,
            handshakeTiming,
            inbound: new MobileReplayGuard(),
            keys,
            outbound: new MobileFrameCounter(),
            reader,
            route,
            runtime: input.runtime,
            sendQueue: Promise.resolve(),
            socket,
        };
    } catch (error) {
        input.signal?.removeEventListener('abort', onAbort);
        reader.close();
        socket.close();
        throw error;
    }
};
