import type { ServerEvent } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import type { ExternalOpenDecision } from '../external-links';
import { createTrustedDomainsCache, openExternalUrl } from '../external-links';

function dependencies(decision: ExternalOpenDecision = 'open_once') {
    return {
        getTrustedDomains: vi.fn(() => Promise.resolve([] as string[])),
        open: vi.fn(() => Promise.resolve()),
        prompt: vi.fn(() => Promise.resolve(decision)),
        trust: vi.fn(() => Promise.resolve()),
    };
}

const ALLOW_TRUST = { allowTrust: true } as const;

describe('openExternalUrl', () => {
    it.each([
        ['not a URL', 'invalid_url'],
        ['file:///tmp/private', 'unsupported_protocol'],
        ['javascript:alert(1)', 'unsupported_protocol'],
        ['https://user:secret@example.com', 'credentials_not_allowed'],
    ] as const)('rejects %s before confirmation or OS dispatch', async (url, reason) => {
        const target = dependencies();

        await expect(openExternalUrl(url, target, ALLOW_TRUST)).resolves.toEqual({
            status: 'rejected',
            reason,
        });
        expect(target.getTrustedDomains).not.toHaveBeenCalled();
        expect(target.prompt).not.toHaveBeenCalled();
        expect(target.open).not.toHaveBeenCalled();
    });

    it('returns canceled without dispatching the URL', async () => {
        const target = dependencies('cancel');

        await expect(
            openExternalUrl('https://example.com/path', target, ALLOW_TRUST),
        ).resolves.toEqual({
            status: 'canceled',
        });
        expect(target.prompt).toHaveBeenCalledOnce();
        expect(target.trust).not.toHaveBeenCalled();
        expect(target.open).not.toHaveBeenCalled();
    });

    it('normalizes and dispatches a confirmed HTTP(S) URL exactly once', async () => {
        const target = dependencies();

        await expect(
            openExternalUrl('https://example.com/a b', target, ALLOW_TRUST),
        ).resolves.toEqual({
            status: 'opened',
        });
        expect(target.prompt).toHaveBeenCalledWith(new URL('https://example.com/a%20b'), undefined);
        expect(target.trust).not.toHaveBeenCalled();
        expect(target.open).toHaveBeenCalledOnce();
        expect(target.open).toHaveBeenCalledWith('https://example.com/a%20b');
    });

    it('opens a trusted origin without prompting again', async () => {
        const target = dependencies();
        target.getTrustedDomains.mockResolvedValueOnce(['https://example.com']);

        await expect(
            openExternalUrl('https://example.com/again', target, ALLOW_TRUST),
        ).resolves.toEqual({
            status: 'opened',
        });
        expect(target.prompt).not.toHaveBeenCalled();
        expect(target.open).toHaveBeenCalledWith('https://example.com/again');
    });

    it('persists the exact origin before opening when the user trusts it', async () => {
        const target = dependencies('trust');

        await expect(
            openExternalUrl('https://example.com/path?q=1', target, ALLOW_TRUST),
        ).resolves.toEqual({
            status: 'opened',
        });
        expect(target.trust).toHaveBeenCalledWith('https://example.com');
        expect(target.trust.mock.invocationCallOrder[0]).toBeLessThan(
            target.open.mock.invocationCallOrder[0],
        );
        expect(target.open).toHaveBeenCalledWith('https://example.com/path?q=1');
    });

    it('offers the parent domain to the prompt and persists it as a wildcard rule', async () => {
        const target = dependencies('trust_parent');

        await expect(
            openExternalUrl('https://api.venice.ai/api/v1', target, ALLOW_TRUST),
        ).resolves.toEqual({ status: 'opened' });
        expect(target.prompt).toHaveBeenCalledWith(
            new URL('https://api.venice.ai/api/v1'),
            'venice.ai',
        );
        expect(target.trust).toHaveBeenCalledWith('https://*.venice.ai');
        expect(target.open).toHaveBeenCalledWith('https://api.venice.ai/api/v1');
    });

    it('refuses a wildcard decision for a host that was never offered one', async () => {
        const target = dependencies('trust_parent');

        await expect(
            openExternalUrl('https://example.com/page', target, ALLOW_TRUST),
        ).resolves.toEqual({ status: 'canceled' });
        expect(target.prompt).toHaveBeenCalledWith(new URL('https://example.com/page'), undefined);
        expect(target.trust).not.toHaveBeenCalled();
        expect(target.open).not.toHaveBeenCalled();
    });

    it('does not persist trust when the caller allows only a one-time open', async () => {
        const target = dependencies('trust');

        await expect(
            openExternalUrl('https://example.com/path', target, { allowTrust: false }),
        ).resolves.toEqual({ status: 'canceled' });
        expect(target.trust).not.toHaveBeenCalled();
        expect(target.open).not.toHaveBeenCalled();
    });

    it('opens loopback URLs without a prompt or a persisted rule', async () => {
        const target = dependencies();

        await expect(
            openExternalUrl('http://127.0.0.1:5173', target, ALLOW_TRUST),
        ).resolves.toEqual({
            status: 'opened',
        });
        expect(target.prompt).not.toHaveBeenCalled();
        expect(target.trust).not.toHaveBeenCalled();
    });

    it('does not open when persisting a trusted origin fails', async () => {
        const target = dependencies('trust');
        target.trust.mockRejectedValueOnce(new Error('settings unavailable'));

        await expect(openExternalUrl('https://example.com', target, ALLOW_TRUST)).rejects.toThrow(
            'settings unavailable',
        );
        expect(target.open).not.toHaveBeenCalled();
    });

    it('propagates an OS dispatch failure instead of reporting success', async () => {
        const target = dependencies();
        target.open.mockRejectedValueOnce(new Error('browser unavailable'));

        await expect(openExternalUrl('https://example.com', target, ALLOW_TRUST)).rejects.toThrow(
            'browser unavailable',
        );
    });
});

describe('createTrustedDomainsCache', () => {
    it('caches loaded domains and coalesces concurrent cold reads', async () => {
        const firstLoad = Promise.withResolvers<readonly string[]>();
        const load = vi.fn(() => firstLoad.promise);
        const cache = createTrustedDomainsCache(load);

        const a = cache.get();
        const b = cache.get();
        expect(load).toHaveBeenCalledTimes(1);

        firstLoad.resolve(['https://example.com']);
        await expect(Promise.all([a, b])).resolves.toEqual([
            ['https://example.com'],
            ['https://example.com'],
        ]);

        await expect(cache.get()).resolves.toEqual(['https://example.com']);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('invalidates on settings.changed, reconnect, and ready events without caching stale reads', async () => {
        const staleLoad = Promise.withResolvers<readonly string[]>();
        const load = vi
            .fn<() => Promise<readonly string[]>>()
            .mockImplementationOnce(() => staleLoad.promise)
            .mockResolvedValueOnce(['https://fresh.example'])
            .mockResolvedValueOnce(['https://reconnected.example'])
            .mockResolvedValueOnce(['https://ready.example']);
        const cache = createTrustedDomainsCache(load);

        const first = cache.get();
        cache.observe({ event: 'settings.changed', payload: { source: '{}' } });
        staleLoad.resolve(['https://stale.example']);
        await expect(first).resolves.toEqual(['https://stale.example']);

        await expect(cache.get()).resolves.toEqual(['https://fresh.example']);
        expect(load).toHaveBeenCalledTimes(2);

        cache.observe({ event: 'host.connectionChanged' } as ServerEvent);
        await expect(cache.get()).resolves.toEqual(['https://reconnected.example']);
        expect(load).toHaveBeenCalledTimes(3);

        cache.observe({
            event: 'runtime.status',
            payload: { status: 'ready' },
        } as ServerEvent);
        await expect(cache.get()).resolves.toEqual(['https://ready.example']);
        expect(load).toHaveBeenCalledTimes(4);
    });

    it('applies direct updates and retries after a rejected cold read', async () => {
        const load = vi
            .fn<() => Promise<readonly string[]>>()
            .mockRejectedValueOnce(new Error('temporary timeout'))
            .mockResolvedValueOnce(['https://recovered.example']);
        const cache = createTrustedDomainsCache(load);

        await expect(cache.get()).rejects.toThrow('temporary timeout');
        await expect(cache.get()).resolves.toEqual(['https://recovered.example']);
        expect(load).toHaveBeenCalledTimes(2);

        cache.set(['https://recovered.example', 'https://trusted.example']);
        await expect(cache.get()).resolves.toEqual([
            'https://recovered.example',
            'https://trusted.example',
        ]);
        expect(load).toHaveBeenCalledTimes(2);
    });
});
