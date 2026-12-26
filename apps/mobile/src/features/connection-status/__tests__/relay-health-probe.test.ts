import { describe, expect, it, vi } from 'vitest';

import { probeRelayHealth, relayHealthUrl } from '../relay-health-probe';

describe('relay-health-probe', () => {
    it('maps ws and wss URLs to http/https /health preserving base paths without queries', () => {
        expect(relayHealthUrl('wss://relay.example.test/caxri/?token=1#frag')).toBe(
            'https://relay.example.test/caxri/health',
        );
        expect(relayHealthUrl('wss://relay.example.test/')).toBe(
            'https://relay.example.test/health',
        );
        expect(relayHealthUrl('ws://127.0.0.1:4190')).toBe('http://127.0.0.1:4190/health');
        expect(relayHealthUrl('ftp://relay.example.test')).toBeNull();
    });

    it('parses both minimal and extended /health payloads matching relayHealthResponseSchema', async () => {
        const fetchImpl = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                Response.json(
                    {
                        status: 'ok',
                        protocolVersion: 1,
                        hosts: 2,
                        connections: 1,
                        standbys: 1,
                    },
                    { status: 200 },
                ),
            )
            .mockResolvedValueOnce(
                Response.json(
                    {
                        status: 'ok',
                        protocolVersion: 1,
                        hosts: 3,
                        connections: 2,
                        standbys: 1,
                        pending: 1,
                        uptimeMs: 60_000,
                        bufferedBytes: 1_024,
                        maxBufferedBytes: 67_108_864,
                    },
                    { status: 200 },
                ),
            );
        let clock = 1_000;
        const now = () => (clock += 25);

        const first = await probeRelayHealth('wss://relay.example.test', { fetchImpl, now });
        expect(first).toMatchObject({
            kind: 'ok',
            protocolVersion: 1,
            hosts: 2,
            connections: 1,
            standbys: 1,
        });
        expect(first.kind === 'ok' ? first.uptimeMs : undefined).toBeUndefined();
        expect(first.kind === 'ok' ? first.pending : undefined).toBeUndefined();

        const second = await probeRelayHealth('wss://relay.example.test', { fetchImpl, now });
        expect(second).toMatchObject({
            kind: 'ok',
            protocolVersion: 1,
            hosts: 3,
            connections: 2,
            standbys: 1,
            pending: 1,
            uptimeMs: 60_000,
            bufferedBytes: 1_024,
            maxBufferedBytes: 67_108_864,
        });
        expect(fetchImpl).toHaveBeenCalledWith('https://relay.example.test/health', {
            method: 'GET',
            cache: 'no-store',
            signal: expect.any(AbortSignal) as AbortSignal,
        });
    });

    it('returns discriminated unreachable errors on HTTP failure, invalid payload, shutting-down, and timeout', async () => {
        const httpError = await probeRelayHealth('wss://relay.example.test', {
            fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('no', { status: 503 })),
        });
        expect(httpError).toMatchObject({ kind: 'unreachable', reason: 'http-error', status: 503 });

        const invalid = await probeRelayHealth('wss://relay.example.test', {
            fetchImpl: vi
                .fn<typeof fetch>()
                .mockResolvedValue(Response.json({ ok: false }, { status: 200 })),
        });
        expect(invalid).toMatchObject({ kind: 'unreachable', reason: 'invalid-response' });

        const shuttingDown = await probeRelayHealth('wss://relay.example.test', {
            fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
                Response.json(
                    {
                        status: 'shutting-down',
                        protocolVersion: 1,
                        hosts: 0,
                        connections: 0,
                        standbys: 0,
                    },
                    { status: 200 },
                ),
            ),
        });
        expect(shuttingDown).toMatchObject({ kind: 'unreachable', reason: 'invalid-response' });

        vi.useFakeTimers();
        try {
            const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
                return new Promise((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
                });
            });
            const pending = probeRelayHealth('wss://relay.example.test', {
                fetchImpl,
                timeoutMs: 500,
            });
            await vi.advanceTimersByTimeAsync(500);
            await expect(pending).resolves.toMatchObject({
                kind: 'unreachable',
                reason: 'timeout',
            });
        } finally {
            vi.useRealTimers();
        }
    });
});
