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

    it('parses both legacy /health and extended /health payloads with uptimeMs and bufferedBytes', async () => {
        const fetchImpl = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
                Response.json(
                    {
                        ok: true,
                        version: '1.0.0',
                        hosts: 2,
                        splices: 1,
                        pending: 0,
                        maxSplices: 64,
                    },
                    { status: 200 },
                ),
            )
            .mockResolvedValueOnce(
                Response.json(
                    {
                        ok: true,
                        version: '1.1.0',
                        hosts: 3,
                        splices: 2,
                        pending: 1,
                        maxSplices: 64,
                        uptimeMs: 60_000,
                        bufferedBytes: 1_024,
                    },
                    { status: 200 },
                ),
            );
        let clock = 1_000;
        const now = () => (clock += 25);

        const first = await probeRelayHealth('wss://relay.example.test', { fetchImpl, now });
        expect(first).toMatchObject({
            kind: 'ok',
            version: '1.0.0',
            hosts: 2,
            splices: 1,
            maxSplices: 64,
        });
        expect(first.kind === 'ok' ? first.uptimeMs : undefined).toBeUndefined();

        const second = await probeRelayHealth('wss://relay.example.test', { fetchImpl, now });
        expect(second).toMatchObject({
            kind: 'ok',
            version: '1.1.0',
            uptimeMs: 60_000,
            bufferedBytes: 1_024,
        });
        expect(fetchImpl).toHaveBeenCalledWith('https://relay.example.test/health', {
            method: 'GET',
            cache: 'no-store',
            signal: expect.any(AbortSignal) as AbortSignal,
        });
    });

    it('returns discriminated unreachable errors on HTTP failure, invalid payload, and timeout', async () => {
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
