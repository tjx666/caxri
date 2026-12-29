import type { AddressInfo } from 'node:net';

import {
    decodeHex,
    RELAY_PROTOCOL_VERSION,
    relayHostRegisterSchema,
} from '@caxri/mobile-transport';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type WebSocket from 'ws';
import { WebSocketServer } from 'ws';

import { messageText } from '../../gateway/socket-message';
import { RelayHostConnector } from '../host-connector';

const SECRET_KEY = decodeHex('42'.repeat(32), 32);
const KEY_A = 'a'.repeat(64);

async function startSilentRelay() {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1', autoPong: false });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const sockets: Array<{ firstMessage: Promise<unknown>; socket: WebSocket }> = [];
    server.on('connection', (socket) => {
        const firstMessage = new Promise<unknown>((resolve) => {
            socket.once('message', (data) => resolve(JSON.parse(messageText(data))));
        });
        sockets.push({ firstMessage, socket });
        socket.send(
            JSON.stringify({
                type: 'relay-challenge',
                version: RELAY_PROTOCOL_VERSION,
                nonce: '01'.repeat(32),
            }),
        );
    });
    const port = (server.address() as AddressInfo).port;
    return {
        url: `ws://127.0.0.1:${port}`,
        nextHost: async () => {
            await vi.waitFor(() => expect(sockets.length).toBeGreaterThanOrEqual(1));
            return sockets[0];
        },
        accept: async (
            entry: { firstMessage: Promise<unknown>; socket: WebSocket },
            hostId: string,
        ) => {
            relayHostRegisterSchema.parse(await entry.firstMessage);
            entry.socket.send(
                JSON.stringify({
                    type: 'host-registered',
                    version: RELAY_PROTOCOL_VERSION,
                    hostId,
                }),
            );
        },
        close: () =>
            new Promise<void>((resolve) => {
                for (const client of server.clients) client.terminate();
                server.close(() => resolve());
            }),
    };
}

describe('RelayHostConnector liveness', () => {
    const cleanups: Array<() => Promise<void> | void> = [];
    afterEach(async () => {
        const pending = [...cleanups];
        cleanups.length = 0;
        await Promise.all(pending.map((cleanup) => Promise.resolve(cleanup())));
    });

    it('treats incoming ping frames as control liveness without timing out', async () => {
        const relay = await startSilentRelay();
        cleanups.push(() => relay.close());
        const connector = new RelayHostConnector({
            url: relay.url,
            secretKey: SECRET_KEY,
            grants: () => [{ keyHash: KEY_A }],
            canAccept: () => true,
            onConnection: vi.fn(),
            random: () => 0,
            timing: {
                initialBackoffMs: 20,
                maxBackoffMs: 80,
                pingIntervalMs: 40,
                pongTimeoutMs: 140,
            },
        });
        cleanups.push(() => connector.stop());
        const first = relay.nextHost();
        connector.start();
        const entry = await first;
        await relay.accept(entry, connector.hostId);
        await vi.waitFor(() => expect(connector.state).toBe('online'));
        const pinger = setInterval(() => entry.socket.ping(), 25);
        try {
            await new Promise((resolve) => setTimeout(resolve, 260));
        } finally {
            clearInterval(pinger);
        }
        expect(connector.state).toBe('online');
    });

    it('probes control immediately when wall clock jumps past a sleep gap', async () => {
        let now = 10_000;
        const relay = await startSilentRelay();
        cleanups.push(() => relay.close());
        const pings: number[] = [];
        const connector = new RelayHostConnector({
            url: relay.url,
            secretKey: SECRET_KEY,
            grants: () => [{ keyHash: KEY_A }],
            canAccept: () => true,
            onConnection: vi.fn(),
            now: () => now,
            random: () => 0,
            timing: {
                initialBackoffMs: 20,
                maxBackoffMs: 80,
                pingIntervalMs: 60,
                pongTimeoutMs: 100_000,
            },
        });
        cleanups.push(() => connector.stop());
        const first = relay.nextHost();
        connector.start();
        const entry = await first;
        entry.socket.on('ping', () => pings.push(now));
        await relay.accept(entry, connector.hostId);
        await vi.waitFor(() => expect(connector.state).toBe('online'));
        // Simulate a 40s sleep jump (< pongTimeoutMs, > sleepJumpMs).
        now += 40_000;
        await vi.waitFor(() => expect(pings.length).toBeGreaterThanOrEqual(1), { timeout: 1_000 });
    });
});
