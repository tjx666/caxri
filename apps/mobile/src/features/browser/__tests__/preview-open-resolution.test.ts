import { describe, expect, it, vi } from 'vitest';

import { createPendingPreviewOpenStore } from '../preview-open-resolution';

describe('createPendingPreviewOpenStore', () => {
    it('resolves the proxy URL for an active preview open and retires it after unmount release', async () => {
        const store = createPendingPreviewOpenStore();
        const id = store.start({
            open: () => Promise.resolve({ url: 'http://127.0.0.1:41234/' }),
        });
        expect(id).not.toBeNull();

        const handle = store.acquire(id!);
        await expect(handle.promise).resolves.toEqual({ url: 'http://127.0.0.1:41234/' });
        handle.release();
        await Promise.resolve();
        await expect(store.acquire(id!).promise).resolves.toBeNull();
    });

    it('survives a synchronous React StrictMode mount-unmount-remount cycle without cancelling', async () => {
        const onFailed = vi.fn();
        const deferred = Promise.withResolvers<{ url: string }>();
        const store = createPendingPreviewOpenStore();
        const id = store.start({
            onFailed,
            open: () => deferred.promise,
        });

        const firstMount = store.acquire(id!);
        firstMount.release();
        const secondMount = store.acquire(id!);
        await Promise.resolve();
        deferred.resolve({ url: 'http://127.0.0.1:45678/' });

        await expect(secondMount.promise).resolves.toEqual({ url: 'http://127.0.0.1:45678/' });
        expect(onFailed).not.toHaveBeenCalled();
        secondMount.release();
    });

    it('invokes onFailed when open rejects while the browser is still mounted', async () => {
        const onFailed = vi.fn();
        const store = createPendingPreviewOpenStore();
        const id = store.start({
            onFailed,
            open: () => Promise.reject(new Error('port closed')),
        });

        const handle = store.acquire(id!);
        await expect(handle.promise).resolves.toBeNull();
        expect(onFailed).toHaveBeenCalledOnce();
        handle.release();
    });

    it('suppresses onFailed and ignores late resolution when released before open settles', async () => {
        const onFailed = vi.fn();
        const deferred = Promise.withResolvers<{ url: string }>();
        const store = createPendingPreviewOpenStore();
        const id = store.start({
            onFailed,
            open: () => deferred.promise,
        });

        const handle = store.acquire(id!);
        handle.release();
        await Promise.resolve();
        deferred.reject(new Error('port closed'));

        await expect(handle.promise).resolves.toBeNull();
        expect(onFailed).not.toHaveBeenCalled();
    });

    it('suppresses duplicate preview taps on the same dedupeKey within the 400 ms cooldown', () => {
        let currentTime = 5_000;
        const open = vi.fn(() => Promise.resolve({ url: 'http://127.0.0.1:5173/' }));
        const store = createPendingPreviewOpenStore({ now: () => currentTime });

        const first = store.start({ dedupeKey: 'session-1:5173', open });
        currentTime += 150;
        const duplicate = store.start({ dedupeKey: 'session-1:5173', open });
        const otherPort = store.start({ dedupeKey: 'session-1:3000', open });
        currentTime += 300;
        const afterCooldown = store.start({ dedupeKey: 'session-1:5173', open });

        expect(first).not.toBeNull();
        expect(duplicate).toBeNull();
        expect(otherPort).not.toBeNull();
        expect(afterCooldown).not.toBeNull();
        expect(open).toHaveBeenCalledTimes(3);
    });

    it('prunes expired pending entries on the next start', async () => {
        let currentTime = 1_000;
        const store = createPendingPreviewOpenStore({ now: () => currentTime });
        const staleId = store.start({
            open: () => Promise.resolve({ url: 'http://127.0.0.1:40001/' }),
        });

        currentTime += 31_000;
        const freshId = store.start({
            open: () => Promise.resolve({ url: 'http://127.0.0.1:40002/' }),
        });

        await expect(store.acquire(staleId!).promise).resolves.toBeNull();
        await expect(store.acquire(freshId!).promise).resolves.toEqual({
            url: 'http://127.0.0.1:40002/',
        });
    });

    it('re-invokes open via handle.retry() after an initial failure and stops retrying after release', async () => {
        let attempts = 0;
        const onFailed = vi.fn();
        const store = createPendingPreviewOpenStore();
        const id = store.start({
            onFailed,
            open: () => {
                attempts += 1;
                if (attempts === 1) return Promise.reject(new Error('port starting'));
                return Promise.resolve({ url: 'http://127.0.0.1:43210/' });
            },
        });

        const handle = store.acquire(id!);
        await expect(handle.promise).resolves.toBeNull();
        expect(onFailed).toHaveBeenCalledTimes(1);

        await expect(handle.retry()).resolves.toEqual({ url: 'http://127.0.0.1:43210/' });
        expect(attempts).toBe(2);

        handle.release();
        await expect(handle.retry()).resolves.toBeNull();
        expect(attempts).toBe(2);
    });
});
