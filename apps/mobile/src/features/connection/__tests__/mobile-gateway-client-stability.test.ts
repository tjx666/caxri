import {
    decodeHex,
    decodeSealedFrame,
    deriveMobileSessionKeys,
    MobileFrameCounter,
    mobilePublicKey,
    MobileReplayGuard,
    nobleMobileFrameCipher,
    openMobilePayload,
    sealMobilePayload,
} from '@caxri/mobile-transport';
import { CAXRI_PROTOCOL_VERSION } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import {
    MAXIMUM_ACTIVE_SUBSCRIPTIONS,
    MAXIMUM_IN_FLIGHT_REQUESTS,
    MAXIMUM_QUEUED_REQUESTS,
} from '../mobile-frame-router';
import type { MobileGatewayRuntime } from '../mobile-gateway-client';
import { pairMobileGateway, reconnectMobileGateway } from '../mobile-gateway-client';
import { MobileGatewayConnection } from '../mobile-gateway-connection';
import { MobileGatewayRequestError, MobileGatewayTimeoutError } from '../mobile-gateway-errors';
import type { EstablishedSession } from '../mobile-gateway-session';
import { createSocketReader } from '../socket-reader';
import {
    connectionId as fixtureConnectionId,
    deviceId as fixtureDeviceId,
    FakeGatewaySocket,
    flushTasks,
    memoryStore,
    mobileCredential,
    pairingLink,
    serverId as fixtureServerId,
} from './mobile-gateway-fixture';
import { ConnectGatewaySocket } from './reconnect-gateway-fixture';

async function flushSealedWrites(session: EstablishedSession): Promise<void> {
    let last: Promise<void>;
    do {
        last = session.sendQueue;
        // eslint-disable-next-line no-await-in-loop -- drains chained async seal-then-write tasks
        await last;
    } while (session.sendQueue !== last);
    await Promise.resolve();
}

const makeSession = (
    route: 'direct' | 'relay' = 'direct',
    options?: { autoAckHeartbeat?: boolean },
) => {
    const clientSecret = decodeHex('11'.repeat(32), 32);
    const serverSecret = decodeHex('22'.repeat(32), 32);
    const connId = decodeHex(fixtureConnectionId, 16);
    const keys = deriveMobileSessionKeys({
        localSecretKey: clientSecret,
        peerPublicKey: mobilePublicKey(serverSecret),
        presharedKey: decodeHex('33'.repeat(32), 32),
        transcript: {
            mode: 'connect',
            serverId: fixtureServerId,
            principalId: `paired-device:${fixtureDeviceId}`,
            connectionId: connId,
            clientPublicKey: mobilePublicKey(clientSecret),
            serverPublicKey: mobilePublicKey(serverSecret),
            clientNonce: decodeHex('44'.repeat(32), 32),
            serverNonce: decodeHex('55'.repeat(32), 32),
        },
    });
    const sent: Array<{ type: string; id?: string; nonce?: string; request?: { id: string } }> = [];
    let serverCounter = 0;
    let pushFrame: ((frame: ArrayBuffer) => void) | undefined;
    const sendFromServer = (payload: unknown) => {
        const frame = sealMobilePayload(
            keys.serverToClient,
            {
                connectionId: connId,
                counter: serverCounter++,
                deviceId: fixtureDeviceId,
                direction: 'server-to-client',
            },
            payload,
        );
        const arrayBuffer = frame.buffer.slice(
            frame.byteOffset,
            frame.byteOffset + frame.byteLength,
        );
        pushFrame?.(arrayBuffer);
    };
    const socket = {
        close: vi.fn(),
        readyState: 1,
        send: (frame: Uint8Array) => {
            const { ciphertext, counter } = decodeSealedFrame(frame);
            const payload = openMobilePayload(
                keys.clientToServer,
                {
                    connectionId: connId,
                    counter,
                    deviceId: fixtureDeviceId,
                    direction: 'client-to-server',
                },
                ciphertext,
            ) as { type: string; id?: string; nonce?: string; request?: { id: string } };
            sent.push(payload);
            if (options?.autoAckHeartbeat && payload.type === 'heartbeat' && payload.nonce) {
                const { nonce } = payload;
                queueMicrotask(() => sendFromServer({ type: 'heartbeat-ack', nonce }));
            }
        },
    };
    const reader = createSocketReader({
        addEventListener: (event: string, listener: (event: { data: unknown }) => void) => {
            if (event === 'message') pushFrame = (data) => listener({ data });
        },
        close: socket.close,
        removeEventListener: () => {},
    } as unknown as WebSocket);
    let nextRandom = 0;
    const runtime: MobileGatewayRuntime = {
        frameCipher: nobleMobileFrameCipher,
        openWebSocket: () => socket as unknown as WebSocket,
        platform: 'android',
        randomBytes: (length) => {
            const bytes = new Uint8Array(length);
            bytes[length - 1] = nextRandom & 0xff;
            bytes[length - 2] = (nextRandom >> 8) & 0xff;
            nextRandom += 1;
            return bytes;
        },
    };
    const session: EstablishedSession = {
        connectionId: connId,
        deviceId: fixtureDeviceId,
        generation: 1,
        inbound: new MobileReplayGuard(),
        keys,
        outbound: new MobileFrameCounter(),
        reader,
        route,
        runtime,
        sendQueue: Promise.resolve(),
        socket: socket as unknown as WebSocket,
    };
    return { sendFromServer, sent, session, socket };
};

describe('mobile gateway client stability', () => {
    it('queues overflow requests FIFO, drains on reply settle, rejects full queue with CAPACITY, and keeps socket open on queued timeout', async () => {
        const { sendFromServer, sent, session, socket } = makeSession('direct');
        const connection = new MobileGatewayConnection(session, async () => {});
        const onTermination = vi.fn();
        connection.onTermination(onTermination);
        vi.useFakeTimers();
        try {
            const inFlight = Array.from({ length: MAXIMUM_IN_FLIGHT_REQUESTS }, () =>
                connection.request('mobile.dashboard', {}),
            );
            await flushSealedWrites(session);
            expect(sent).toHaveLength(MAXIMUM_IN_FLIGHT_REQUESTS);

            const queued = Array.from({ length: MAXIMUM_QUEUED_REQUESTS }, () =>
                connection.request('mobile.dashboard', {}),
            );
            await flushSealedWrites(session);
            expect(sent).toHaveLength(MAXIMUM_IN_FLIGHT_REQUESTS);

            await expect(connection.request('mobile.dashboard', {})).rejects.toMatchObject({
                code: 'CAPACITY',
            });

            // Reply to the first in-flight request; the oldest queued request must dispatch immediately.
            const firstId = sent[0].request!.id;
            sendFromServer({
                type: 'reply',
                reply: {
                    protocolVersion: CAXRI_PROTOCOL_VERSION,
                    id: firstId,
                    ok: true,
                    result: {
                        hostDisplayName: 'Test',
                        deviceRole: 'view',
                        projects: [],
                        sessions: [],
                        groupTotals: { pinned: 0, attention: 0, working: 0, idle: 0 },
                        total: 0,
                        truncated: false,
                    },
                },
            });
            await expect(inFlight[0]).resolves.toMatchObject({ total: 0 });
            await flushSealedWrites(session);
            expect(sent).toHaveLength(MAXIMUM_IN_FLIGHT_REQUESTS + 1);

            // Let remaining queued requests expire in queue; socket must stay open.
            const queuedRejections = queued
                .slice(1)
                .map((promise) =>
                    expect(promise).rejects.toBeInstanceOf(MobileGatewayTimeoutError),
                );
            const inFlightRejections = inFlight
                .slice(1)
                .map((promise) =>
                    expect(promise).rejects.toBeInstanceOf(MobileGatewayTimeoutError),
                );
            const dispatchedQueued = expect(queued[0]).rejects.toBeInstanceOf(
                MobileGatewayTimeoutError,
            );
            await vi.advanceTimersByTimeAsync(3_500);
            await Promise.all([...queuedRejections, ...inFlightRejections, dispatchedQueued]);
            expect(onTermination).not.toHaveBeenCalled();
            expect(socket.close).not.toHaveBeenCalled();
        } finally {
            connection.close('unmounted');
            vi.useRealTimers();
        }
    });

    it('fails fast with CAPACITY when active subscriptions reach MAXIMUM_ACTIVE_SUBSCRIPTIONS', async () => {
        const { sendFromServer, sent, session } = makeSession('direct');
        const connection = new MobileGatewayConnection(session, async () => {});
        try {
            for (let index = 0; index < MAXIMUM_ACTIVE_SUBSCRIPTIONS; index += 1) {
                const promise = connection.subscribe({ kind: 'dashboard' }, vi.fn());
                // eslint-disable-next-line no-await-in-loop -- serializes subscribe ACKs up to capacity
                await flushSealedWrites(session);
                const id = sent.at(-1)!.id!;
                sendFromServer({
                    type: 'reply',
                    reply: {
                        protocolVersion: CAXRI_PROTOCOL_VERSION,
                        id,
                        ok: true,
                        result: { subscriptionId: `sub-${index}` },
                    },
                });
                // eslint-disable-next-line no-await-in-loop -- waits for each subscription to register
                await promise;
            }
            const beforeCount = sent.length;
            await expect(
                connection.subscribe({ kind: 'dashboard' }, vi.fn()),
            ).rejects.toBeInstanceOf(MobileGatewayRequestError);
            await expect(
                connection.subscribe({ kind: 'dashboard' }, vi.fn()),
            ).rejects.toMatchObject({ code: 'CAPACITY' });
            expect(sent).toHaveLength(beforeCount);
        } finally {
            connection.close('unmounted');
        }
    });

    it('fires onRouteUpgrade without closing the Relay socket and allows resuming probes', async () => {
        vi.useFakeTimers();
        try {
            const { session, socket } = makeSession('relay', { autoAckHeartbeat: true });
            let probes = 0;
            const connection = new MobileGatewayConnection(session, async () => {}, {
                directProbe: () => {
                    probes += 1;
                    return Promise.resolve(true);
                },
            });
            const onUpgrade = vi.fn();
            const onTermination = vi.fn();
            connection.onRouteUpgrade(onUpgrade);
            connection.onTermination(onTermination);
            connection.setForeground(true);

            // Advance past 60s minimum Relay age and 3 consecutive 30s probes.
            await vi.advanceTimersByTimeAsync(90_000);
            expect(probes).toBe(3);
            expect(onUpgrade).toHaveBeenCalledOnce();
            expect(onTermination).not.toHaveBeenCalled();
            expect(socket.close).not.toHaveBeenCalled();

            // Simulate upgrade failure: resume probing restarts the streak cleanly.
            connection.resumeDirectRouteProbe();
            await vi.advanceTimersByTimeAsync(90_000);
            expect(onUpgrade).toHaveBeenCalledTimes(2);
            expect(onTermination).not.toHaveBeenCalled();
            connection.close('unmounted');
        } finally {
            vi.useRealTimers();
        }
    });

    it('resolves waitForReady after ready frame and rejects when closed early', async () => {
        const directCredential = {
            ...mobileCredential,
            addresses: ['192.168.1.5'],
            relay: undefined,
        };
        const { store } = memoryStore();
        let socket: ConnectGatewaySocket | undefined;
        const runtime: MobileGatewayRuntime = {
            frameCipher: nobleMobileFrameCipher,
            openWebSocket: () => {
                socket = new ConnectGatewaySocket();
                return socket as unknown as WebSocket;
            },
            platform: 'android',
            randomBytes: (bytes) => new Uint8Array(bytes).fill(128),
        };
        const connection = await reconnectMobileGateway(directCredential, runtime, store);
        let isReadyResolved = false;
        const readyPromise = (async () => {
            await connection.waitForReady();
            isReadyResolved = true;
        })();
        await flushTasks();
        expect(isReadyResolved).toBe(false);
        socket!.sendReady();
        await readyPromise;
        expect(isReadyResolved).toBe(true);
        connection.close('unmounted');

        let failingSocket: ConnectGatewaySocket | undefined;
        const failingRuntime: MobileGatewayRuntime = {
            ...runtime,
            openWebSocket: () => {
                failingSocket = new ConnectGatewaySocket();
                return failingSocket as unknown as WebSocket;
            },
        };
        const failingConnection = await reconnectMobileGateway(
            directCredential,
            failingRuntime,
            store,
        );
        expect(failingSocket).toBeDefined();
        const rejected = expect(failingConnection.waitForReady()).rejects.toThrow('closed');
        failingConnection.close('superseded');
        await rejected;
    });

    it('supports directOnly reconnects and refuses when no direct route exists', async () => {
        const urls: string[] = [];
        const { store } = memoryStore();
        const runtime: MobileGatewayRuntime = {
            frameCipher: nobleMobileFrameCipher,
            openWebSocket: (url) => {
                urls.push(url);
                return new ConnectGatewaySocket() as unknown as WebSocket;
            },
            platform: 'android',
            randomBytes: (bytes) => new Uint8Array(bytes).fill(128),
        };
        const connection = await reconnectMobileGateway(
            {
                ...mobileCredential,
                addresses: ['192.168.1.5'],
                relay: { url: 'wss://relay.example.com', hostId: 'a'.repeat(64) },
            },
            runtime,
            store,
            { directOnly: true },
        );
        expect(urls.every((url) => !url.includes('relay.example.com'))).toBe(true);
        connection.close('unmounted');

        await expect(
            reconnectMobileGateway(
                {
                    ...mobileCredential,
                    addresses: [],
                    relay: { url: 'wss://relay.example.com', hostId: 'a'.repeat(64) },
                },
                runtime,
                store,
                { directOnly: true },
            ),
        ).rejects.toThrow('No direct route');
    });

    it('keeps waitForReady resolved immediately on paired connections without expectReady', async () => {
        const runtime: MobileGatewayRuntime = {
            frameCipher: nobleMobileFrameCipher,
            openWebSocket: () => new FakeGatewaySocket(false, 0, true) as unknown as WebSocket,
            platform: 'android',
            randomBytes: (bytes) => new Uint8Array(bytes).fill(128),
        };
        const { store } = memoryStore();
        const paired = await pairMobileGateway({
            displayName: 'Pixel fixture',
            pairingLink,
            runtime,
            store,
        });
        await expect(paired.connection.waitForReady()).resolves.toBeUndefined();
        paired.connection.close('unmounted');
    });
});
