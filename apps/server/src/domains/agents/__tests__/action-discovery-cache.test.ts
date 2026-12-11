import { describe, expect, it, vi } from 'vitest';

import { ACTION_DISCOVERY_TTL_MS, ActionDiscoveryCache } from '../action-discovery';

describe('ActionDiscoveryCache', () => {
    it('scans once per key within the TTL and again after it', async () => {
        let time = 0;
        const cache = new ActionDiscoveryCache<string>(() => time);
        const load = vi.fn(() => Promise.resolve('scan'));

        await cache.get('a', load);
        await cache.get('a', load);
        await cache.get('b', load);
        expect(load).toHaveBeenCalledTimes(2);

        time = ACTION_DISCOVERY_TTL_MS;
        await cache.get('a', load);
        expect(load).toHaveBeenCalledTimes(3);
    });

    it('shares an in-flight scan between concurrent callers', async () => {
        const cache = new ActionDiscoveryCache<string>();
        const { promise, resolve: release } = Promise.withResolvers<string>();
        const load = vi.fn(() => promise);
        const results = Promise.all([cache.get('a', load), cache.get('a', load)]);
        release('scan');
        await expect(results).resolves.toEqual(['scan', 'scan']);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('does not keep a failed scan', async () => {
        const cache = new ActionDiscoveryCache<string>();
        const load = vi
            .fn()
            .mockRejectedValueOnce(new Error('disk busy'))
            .mockResolvedValueOnce('scan');
        await expect(cache.get('a', load)).rejects.toThrow('disk busy');
        await expect(cache.get('a', load)).resolves.toBe('scan');
    });
});
