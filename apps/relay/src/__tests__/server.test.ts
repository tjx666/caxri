import { Buffer } from 'node:buffer';
import { connect } from 'node:net';

import { relayCloseCodes, relayEndpoint, relayPaths } from '@caxri/mobile-transport';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import type { StartedRelay } from './harness';
import {
    closed,
    connectClient,
    deviceAccess,
    FakeHost,
    opened,
    parkStandby,
    startRelay,
    waitFor,
} from './harness';

const device = deviceAccess(1);
const other = deviceAccess(2);
const running: StartedRelay[] = [];

const relayUp = async (overrides?: Parameters<typeof startRelay>[0]) => {
    const started = await startRelay(overrides);
    running.push(started);
    return started;
};

afterEach(async () => {
    const relays = running.map(({ relay }) => relay);
    running.length = 0;
    await Promise.all(relays.map((relay) => relay.close()));
});

describe('relay host registration', () => {
    it('splices a granted client to its host and echoes frames unchanged', async () => {
        const { baseUrl, lines, relay } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);

        const { socket, frames } = await connectClient(baseUrl, host.hostId, device.accessKey);
        expect(await frames.next()).toEqual({ type: 'relay-ready', version: 1 });
        socket.send(JSON.stringify({ hello: 'world' }));
        expect(await frames.next()).toEqual({ hello: 'world' });
        socket.send(Buffer.from([1, 2, 3]), { binary: true });
        expect([...((await frames.next()) as Buffer)]).toEqual([1, 2, 3]);
        expect(relay.stats()).toEqual({ hosts: 1, connections: 1, standbys: 0 });

        const end = closed(host.dataSockets[0]!);
        socket.close(4001, 'heartbeat-timeout');
        expect(await end).toEqual({ code: 4001, reason: 'heartbeat-timeout' });
        await waitFor(() => lines.some((line) => line.event === 'relay.connection_ended'));
        const ended = lines.find((line) => line.event === 'relay.connection_ended')!;
        expect(ended).toMatchObject({ cause: 'client-closed', bytesUp: 20 });
        expect(JSON.stringify(lines)).not.toContain(device.accessKey);
        expect(JSON.stringify(lines)).not.toContain(host.hostId);
    });

    it('records heartbeat-timeout when a client stops answering pings', async () => {
        const { baseUrl, lines } = await relayUp({
            heartbeatIntervalMs: 20,
            heartbeatMissLimit: 2,
        });
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);
        // A silent peer: the client never answers the Relay's pings, as behind a NAT that dropped its mapping.
        const { frames } = await connectClient(baseUrl, host.hostId, device.accessKey, {
            autoPong: false,
        });
        expect(await frames.next()).toEqual({ type: 'relay-ready', version: 1 });
        await waitFor(() => lines.some((line) => line.event === 'relay.connection_ended'));
        expect(lines.find((line) => line.event === 'relay.connection_ended')).toMatchObject({
            cause: 'heartbeat-timeout',
        });
    });

    it('rejects a forged proof and replaces an older verified registration', async () => {
        const { baseUrl } = await relayUp();
        const host = new FakeHost(baseUrl);
        const forger = new FakeHost(baseUrl);
        // Signs with another host's secret key, so the proof cannot match the claimed public key.
        void forger.register([], host.key.secretKey);
        expect(await closed(forger.control)).toMatchObject({ code: relayCloseCodes.unauthorized });

        await host.register([{ keyHash: device.keyHash }]);
        const firstControl = host.control;
        const replacedClose = closed(firstControl);
        await host.register([{ keyHash: device.keyHash }]);
        expect(await replacedClose).toMatchObject({ code: relayCloseCodes.replaced });

        const { frames } = await connectClient(baseUrl, host.hostId, device.accessKey);
        expect(await frames.next()).toMatchObject({ type: 'relay-ready' });
    });
});

describe('relay client admission', () => {
    it('reports an unknown host as offline and an ungranted key as unauthorized', async () => {
        const { baseUrl } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);

        const offline = await connectClient(baseUrl, 'ab'.repeat(16), device.accessKey);
        expect(await closed(offline.socket)).toMatchObject({
            code: relayCloseCodes['host-offline'],
        });
        const denied = await connectClient(baseUrl, host.hostId, other.accessKey);
        expect(await closed(denied.socket)).toMatchObject({ code: relayCloseCodes.unauthorized });
    });

    it('expires pairing grants and closes clients whose host never dials back', async () => {
        const { baseUrl } = await relayUp({ hostDialTimeoutMs: 100 });
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash, expiresAt: Date.now() + 60_000 }]);
        host.dialBack = false;

        const waiting = await connectClient(baseUrl, host.hostId, device.accessKey);
        expect(await closed(waiting.socket)).toMatchObject({
            code: relayCloseCodes['host-timeout'],
        });

        host.updateGrants([{ keyHash: other.keyHash, expiresAt: Date.now() - 1 }], []);
        await new Promise((resolve) => setTimeout(resolve, 50));
        const expired = await connectClient(baseUrl, host.hostId, other.accessKey);
        expect(await closed(expired.socket)).toMatchObject({ code: relayCloseCodes.unauthorized });
    });

    it('accepts each ticket once and only for its own host', async () => {
        const { baseUrl } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);
        host.dialBack = false;
        const client = await connectClient(baseUrl, host.hostId, device.accessKey);
        await waitFor(() => host.incoming.length === 1);
        const incoming = host.incoming[0]!;

        const wrongHost = await host.accept(incoming, 'cd'.repeat(16));
        expect(await closed(wrongHost)).toMatchObject({ code: relayCloseCodes.unauthorized });
        await host.accept(incoming);
        expect(await client.frames.next()).toMatchObject({ type: 'relay-ready' });
        const reused = await host.accept(incoming);
        expect(await closed(reused)).toMatchObject({ code: relayCloseCodes.unauthorized });
    });

    it('cuts live connections admitted with a removed grant', async () => {
        const { baseUrl } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }, { keyHash: other.keyHash }]);
        const revoked = await connectClient(baseUrl, host.hostId, device.accessKey);
        const kept = await connectClient(baseUrl, host.hostId, other.accessKey);
        await revoked.frames.next();
        await kept.frames.next();

        const revokedClose = closed(revoked.socket);
        host.updateGrants([], [device.keyHash]);
        expect(await revokedClose).toMatchObject({ code: relayCloseCodes.unauthorized });
        kept.socket.send(JSON.stringify({ still: 'open' }));
        expect(await kept.frames.next()).toEqual({ still: 'open' });
    });

    it('forwards frames a client sends before its splice, in order, ahead of later ones', async () => {
        const { baseUrl, lines } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);
        host.dialBack = false;
        const early = ['{"early":1}', '{"early":2}'];
        const client = await connectClient(baseUrl, host.hostId, device.accessKey, {}, early);
        await waitFor(() => host.incoming.length === 1);
        await host.accept(host.incoming[0]!);

        expect(await client.frames.next()).toEqual({ type: 'relay-ready', version: 1 });
        client.socket.send(JSON.stringify({ late: true }));
        expect(await client.frames.next()).toEqual({ early: 1 });
        expect(await client.frames.next()).toEqual({ early: 2 });
        expect(await client.frames.next()).toEqual({ late: true });
        expect(lines.find((line) => line.event === 'relay.connection_spliced')).toMatchObject({
            standby: false,
            earlyFrames: 2,
        });
        client.socket.close(1000);
        await waitFor(() => lines.some((line) => line.event === 'relay.connection_ended'));
        expect(lines.find((line) => line.event === 'relay.connection_ended')).toMatchObject({
            cause: 'client-closed',
            closeCode: 1000,
            bytesUp: 35,
        });
    });

    it('rejects a client that floods frames before its splice immediately', async () => {
        const { baseUrl, lines } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);
        host.dialBack = false;
        const flood = Array.from({ length: 5 }, (_, index) => JSON.stringify({ index }));
        const startedAt = Date.now();
        const client = await connectClient(baseUrl, host.hostId, device.accessKey, {}, flood);
        expect(await closed(client.socket)).toMatchObject({
            code: relayCloseCodes['invalid-request'],
        });
        expect(Date.now() - startedAt).toBeLessThan(2_000);
        const rejections = lines.filter((line) => line.event === 'relay.rejected');
        expect(rejections).toHaveLength(1);
        expect(rejections[0]).toMatchObject({ reason: 'invalid-request' });
    });

    it('releases pre-authentication slots when ws aborts malformed upgrades', async () => {
        const { baseUrl } = await relayUp({ sourcePendingSockets: 2 });
        const { port } = new URL(baseUrl);
        for (let attempt = 0; attempt < 4; attempt += 1) {
            // eslint-disable-next-line no-await-in-loop -- send sequentially to assert each malformed upgrade releases its slot
            const reply = await new Promise<string>((resolve, reject) => {
                const socket = connect(Number(port), '127.0.0.1');
                let received = '';
                socket.on('data', (chunk) => (received += chunk.toString()));
                socket.on('close', () => resolve(received));
                socket.on('error', reject);
                socket.write(
                    `GET ${relayPaths.hostData} HTTP/1.1\r\nHost: relay\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n\r\n`,
                );
            });
            expect(reply).toMatch(/^HTTP\/1\.1 400/u);
        }

        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);
        const client = await connectClient(baseUrl, host.hostId, device.accessKey);
        expect(await client.frames.next()).toEqual({ type: 'relay-ready', version: 1 });
    });

    it('keeps live splices when a grant is renewed in the same update', async () => {
        const { baseUrl } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);
        const client = await connectClient(baseUrl, host.hostId, device.accessKey);
        await client.frames.next();

        host.updateGrants(
            [{ keyHash: device.keyHash, expiresAt: Date.now() + 60_000 }],
            [device.keyHash],
        );
        client.socket.send(JSON.stringify({ renewed: true }));
        expect(await client.frames.next()).toEqual({ renewed: true });
    });

    it('logs unexpected standby drops and separates replacements and host offline closes', async () => {
        const { baseUrl, lines, relay } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }], undefined, { standby: true });

        const first = await parkStandby(baseUrl, host);
        await waitFor(() => relay.stats().standbys === 1);
        const second = await parkStandby(baseUrl, host);
        expect(await closed(first.socket)).toMatchObject({ code: relayCloseCodes.replaced });

        second.socket.terminate();
        await waitFor(() => lines.some((line) => line.event === 'relay.standby_ended'));
        expect(lines.find((line) => line.event === 'relay.standby_ended')).toMatchObject({
            cause: 'host-closed',
            closeCode: 1006,
        });

        const third = await parkStandby(baseUrl, host);
        await waitFor(() => relay.stats().standbys === 1);
        const thirdClose = closed(third.socket);
        host.control.close();
        expect(await thirdClose).toMatchObject({ code: relayCloseCodes['host-offline'] });
        await waitFor(() => lines.some((line) => line.event === 'relay.host_ended'));
        expect(lines.filter((line) => line.event === 'relay.standby_ended')).toHaveLength(1);

        running.length = 0;
        await relay.close();
        const summary = lines.findLast((line) => line.event === 'relay.summary')!;
        expect(summary.total).toMatchObject({ standbyClosed: 1, standbyReplaced: 1 });
    });

    it('skips paused sockets in heartbeat and resets missedPongs on incoming ping', async () => {
        const { baseUrl, lines } = await relayUp({
            heartbeatIntervalMs: 25,
            heartbeatMissLimit: 2,
            hostDialTimeoutMs: 1_000,
        });
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);
        host.dialBack = false;

        // Pending client is paused by `#holdEarlyFrames` until dial-back arrives.
        const pending = await connectClient(baseUrl, host.hostId, device.accessKey);
        await waitFor(() => host.incoming.length === 1);
        await new Promise((resolve) => setTimeout(resolve, 120));
        await host.accept(host.incoming[0]!);
        expect(await pending.frames.next()).toEqual({ type: 'relay-ready', version: 1 });

        // Active client stops auto-ponging but sends periodic pings that prove the path is alive.
        const pingOnly = await connectClient(baseUrl, host.hostId, device.accessKey, {
            autoPong: false,
        });
        await waitFor(() => host.incoming.length === 2);
        await host.accept(host.incoming[1]!);
        expect(await pingOnly.frames.next()).toEqual({ type: 'relay-ready', version: 1 });
        const pinger = setInterval(() => pingOnly.socket.ping(), 15);
        try {
            await new Promise((resolve) => setTimeout(resolve, 120));
        } finally {
            clearInterval(pinger);
        }
        pingOnly.socket.send(JSON.stringify({ alive: true }));
        expect(await pingOnly.frames.next()).toEqual({ alive: true });
        expect(lines.some((line) => line.event === 'relay.connection_ended')).toBe(false);
    });

    it('counts clients that abandon before sending relay-connect', async () => {
        const { baseUrl, lines, relay } = await relayUp();
        const socket = new WebSocket(relayEndpoint(baseUrl, relayPaths.client));
        await opened(socket);
        const done = closed(socket);
        socket.close(1000);
        await done;
        running.length = 0;
        await relay.close();
        const summary = lines.findLast((line) => line.event === 'relay.summary')!;
        expect(summary.total).toMatchObject({ clientAbandoned: 1 });
    });

    it('splices a client to a parked standby socket without a dial-back', async () => {
        const { baseUrl, lines, relay } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }], undefined, { standby: true });
        expect(host.standbyTicket).toMatch(/^[0-9a-f]{64}$/u);
        const standby = await parkStandby(baseUrl, host);
        await waitFor(() => relay.stats().standbys === 1);

        const client = await connectClient(baseUrl, host.hostId, device.accessKey, {}, [
            '{"hello":1}',
        ]);
        expect(await standby.frames.next()).toEqual({ type: 'relay-spliced', version: 1 });
        expect(await standby.frames.next()).toEqual({ hello: 1 });
        expect(await client.frames.next()).toEqual({ type: 'relay-ready', version: 1 });
        standby.socket.send(JSON.stringify({ challenge: true }));
        expect(await client.frames.next()).toEqual({ challenge: true });
        expect(host.incoming).toEqual([]);
        expect(lines.find((line) => line.event === 'relay.connection_spliced')).toMatchObject({
            standby: true,
        });

        // The parked socket was used up, so the next phone falls back to a dial-back.
        const next = await connectClient(baseUrl, host.hostId, device.accessKey);
        expect(await next.frames.next()).toEqual({ type: 'relay-ready', version: 1 });
        expect(host.incoming).toHaveLength(1);
    });

    it('accepts a standby socket only with its current ticket and keeps one per host', async () => {
        const { baseUrl, relay } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }], undefined, { standby: true });
        const forged = await parkStandby(baseUrl, host, '0'.repeat(64));
        expect(await closed(forged.socket)).toMatchObject({ code: relayCloseCodes.unauthorized });

        const first = await parkStandby(baseUrl, host);
        await waitFor(() => relay.stats().standbys === 1);
        const second = await parkStandby(baseUrl, host);
        expect(await closed(first.socket)).toMatchObject({ code: relayCloseCodes.replaced });

        const secondClose = closed(second.socket);
        host.control.close();
        expect(await secondClose).toMatchObject({ code: relayCloseCodes['host-offline'] });
    });

    it('never offers standby to a host that did not ask for it', async () => {
        const { baseUrl } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);
        const client = await connectClient(baseUrl, host.hostId, device.accessKey);
        expect(await client.frames.next()).toEqual({ type: 'relay-ready', version: 1 });
        expect(host.standbyTicket).toBeUndefined();
        expect(host.incoming).toHaveLength(1);
    });

    it('keeps spliced connections when the host control socket drops but fails pending ones', async () => {
        const { baseUrl } = await relayUp({ hostDialTimeoutMs: 5_000 });
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);
        const live = await connectClient(baseUrl, host.hostId, device.accessKey);
        await live.frames.next();
        host.dialBack = false;
        const pending = await connectClient(baseUrl, host.hostId, device.accessKey);
        await waitFor(() => host.incoming.length === 2);

        const pendingClose = closed(pending.socket);
        host.control.close();
        expect(await pendingClose).toMatchObject({ code: relayCloseCodes['host-offline'] });
        live.socket.send(JSON.stringify({ alive: true }));
        expect(await live.frames.next()).toEqual({ alive: true });
    });

    it('maps a vanished peer to peer-gone and enforces the per-source attempt budget', async () => {
        const { baseUrl } = await relayUp({ sourceAttemptsPerMinute: 2 });
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }]);
        const client = await connectClient(baseUrl, host.hostId, device.accessKey);
        await client.frames.next();
        const clientClose = closed(client.socket);
        host.dataSockets[0]!.terminate();
        expect(await clientClose).toMatchObject({ code: relayCloseCodes['peer-gone'] });

        const refused = new WebSocket(relayEndpoint(baseUrl, relayPaths.client));
        const outcome = await new Promise<string>((resolve) => {
            refused.once('unexpected-response', (_request, response) =>
                resolve(String(response.statusCode)),
            );
            refused.once('open', () => resolve('open'));
            refused.once('error', () => resolve('error'));
        });
        expect(outcome).toBe('429');
    });

    it('closes a socket that never sends its first frame', async () => {
        const { baseUrl } = await relayUp({ firstFrameTimeoutMs: 50 });
        const socket = new WebSocket(relayEndpoint(baseUrl, relayPaths.client));
        await opened(socket);
        expect(await closed(socket)).toMatchObject({ code: relayCloseCodes['invalid-request'] });
    });
});

describe('relay health', () => {
    it('reports counts without identifiers and supports HEAD /health', async () => {
        const { baseUrl } = await relayUp();
        const httpUrl = `${baseUrl.replace('ws:', 'http:')}${relayPaths.health}`;
        const response = await fetch(httpUrl);
        expect(await response.json()).toEqual({
            status: 'ok',
            protocolVersion: 1,
            uptimeMs: expect.any(Number) as number,
            bufferedBytes: 0,
            maxBufferedBytes: expect.any(Number) as number,
            pending: 0,
            hosts: 0,
            connections: 0,
            standbys: 0,
        });
        const head = await fetch(httpUrl, { method: 'HEAD' });
        expect(head.status).toBe(200);
        expect(head.headers.get('content-type')).toBe('application/json');
        expect(Number(head.headers.get('content-length'))).toBeGreaterThan(0);
        expect(await head.text()).toBe('');
    });

    it('suppresses idle summaries and emits process gauges on shutdown', async () => {
        const { lines, relay } = await relayUp({
            summaryIntervalMs: 25,
            idleSummaryIntervalMs: 5_000,
        });
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(lines.filter((line) => line.event === 'relay.summary')).toHaveLength(0);
        running.length = 0;
        const closeStartedAt = Date.now();
        await relay.close();
        expect(Date.now() - closeStartedAt).toBeLessThan(500);
        const summaries = lines.filter((line) => line.event === 'relay.summary');
        expect(summaries).toHaveLength(1);
        expect(summaries[0]).toMatchObject({ pending: 0, bufferedBytes: 0 });
        expect(typeof summaries[0]?.rssMiB).toBe('number');
    });

    it('refuses an unparsable request target instead of crashing', async () => {
        const { baseUrl } = await relayUp();
        const { port } = new URL(baseUrl);
        const reply = await new Promise<string>((resolve, reject) => {
            const socket = connect(Number(port), '127.0.0.1');
            let received = '';
            socket.on('data', (chunk) => (received += chunk.toString()));
            socket.on('close', () => resolve(received));
            socket.on('error', reject);
            socket.write(
                'GET http://%zz/ HTTP/1.1\r\nHost: relay\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
            );
        });
        expect(reply).toMatch(/^HTTP\/1\.1 404/u);
        const response = await fetch(`${baseUrl.replace('ws:', 'http:')}${relayPaths.health}`);
        expect(response.status).toBe(200);
    });

    it('closes every socket with shutting-down on close', async () => {
        const { baseUrl, relay } = await relayUp();
        const host = new FakeHost(baseUrl);
        await host.register([]);
        const hostClose = closed(host.control);
        running.length = 0;
        await relay.close();
        expect(await hostClose).toMatchObject({ code: relayCloseCodes['shutting-down'] });
    });

    it('terminates a standby that missed a heartbeat and falls through to dial-back', async () => {
        const { baseUrl, lines, relay } = await relayUp({
            heartbeatIntervalMs: 30,
            heartbeatMissLimit: 4,
        });
        const host = new FakeHost(baseUrl);
        await host.register([{ keyHash: device.keyHash }], undefined, { standby: true });
        // Park a silent standby socket so its missedPongs rises above 0 without being terminated yet.
        const standbySocket = new WebSocket(relayEndpoint(baseUrl, relayPaths.hostData), {
            autoPong: false,
        });
        await opened(standbySocket);
        standbySocket.send(
            JSON.stringify({
                type: 'host-standby',
                version: 1,
                hostId: host.hostId,
                ticket: host.standbyTicket,
            }),
        );
        await waitFor(() => relay.stats().standbys === 1);
        await new Promise((resolve) => setTimeout(resolve, 60));

        const standbyClose = closed(standbySocket);
        const { frames } = await connectClient(baseUrl, host.hostId, device.accessKey);
        expect(await frames.next()).toEqual({ type: 'relay-ready', version: 1 });
        await standbyClose;
        expect(lines.find((line) => line.event === 'relay.connection_spliced')).toMatchObject({
            standby: false,
        });
    });
});
