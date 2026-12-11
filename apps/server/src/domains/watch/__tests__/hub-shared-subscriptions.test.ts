import type parcelWatcher from '@parcel/watcher';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WatchHub } from '../hub';

type SubscribeCallback = Parameters<typeof parcelWatcher.subscribe>[1];

function nativeSubscribe() {
    const unsubscribe = vi.fn(() => Promise.resolve());
    const callbacks: SubscribeCallback[] = [];
    const subscribe = vi.fn((_root: string, callback: SubscribeCallback) => {
        callbacks.push(callback);
        return Promise.resolve({ unsubscribe });
    }) as unknown as typeof parcelWatcher.subscribe;
    return { callbacks, subscribe, unsubscribe };
}

describe('WatchHub shared native subscriptions', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('serves many registrations over one root with a single native subscription', async () => {
        const { callbacks, subscribe, unsubscribe } = nativeSubscribe();
        const hub = new WatchHub({ subscribe, maxNativeSubscriptions: 2 });
        const seen: string[][] = [[], [], []];
        const handles = await Promise.all(
            seen.map((bucket, index) =>
                hub.register({
                    label: 'agent-transcript',
                    root: index === 2 ? '/projects/a/../a/' : '/projects/a',
                    onEvents: (events) => bucket.push(...events.map((event) => event.path)),
                }),
            ),
        );

        expect(subscribe).toHaveBeenCalledOnce();
        expect(handles.map((handle) => handle.mode)).toEqual(['native', 'native', 'native']);
        expect(hub.snapshot().gateTrips).toBe(0);
        callbacks[0](null, [{ path: '/projects/a/t.jsonl', type: 'update' }]);
        expect(seen).toEqual([
            ['/projects/a/t.jsonl'],
            ['/projects/a/t.jsonl'],
            ['/projects/a/t.jsonl'],
        ]);

        await handles[0].dispose();
        await handles[1].dispose();
        expect(unsubscribe).not.toHaveBeenCalled();
        callbacks[0](null, [{ path: '/projects/a/u.jsonl', type: 'update' }]);
        expect(seen[0]).toHaveLength(1);
        expect(seen[2]).toHaveLength(2);

        await handles[2].dispose();
        expect(unsubscribe).toHaveBeenCalledOnce();
        await hub.close();
    });

    it('keeps the Files root native when background registrations pile onto one directory', async () => {
        const { subscribe } = nativeSubscribe();
        const hub = new WatchHub({ subscribe, maxNativeSubscriptions: 2 });
        const transcripts = await Promise.all(
            Array.from({ length: 10 }, () =>
                hub.register({
                    label: 'agent-transcript',
                    root: '/claude/projects/p',
                    onEvents: () => {},
                    fallback: { intervalMs: 500, pollOnce: () => {} },
                }),
            ),
        );
        const files = await hub.register({
            label: 'files-root',
            root: '/work/project',
            onEvents: () => {},
            fallback: { intervalMs: 750, pollOnce: () => {} },
        });

        expect(transcripts.every((handle) => handle.mode === 'native')).toBe(true);
        expect(files.mode).toBe('native');
        expect(hub.snapshot().gateTrips).toBe(0);
        await hub.close();
    });

    it('does not share across different ignore lists and still gates distinct subscriptions', async () => {
        const { subscribe } = nativeSubscribe();
        const hub = new WatchHub({ subscribe, maxNativeSubscriptions: 2 });
        await hub.register({ label: 'a', root: '/r', onEvents: () => {} });
        await hub.register({ label: 'b', root: '/r', ignore: ['x'], onEvents: () => {} });
        const third = await hub.register({
            label: 'c',
            root: '/other',
            onEvents: () => {},
            fallback: { intervalMs: 50, pollOnce: () => {} },
        });

        expect(subscribe).toHaveBeenCalledTimes(2);
        expect(third.mode).toBe('polling');
        await hub.close();
    });

    it('degrades only the registration whose onError escalates, leaving siblings native', async () => {
        const { callbacks, subscribe, unsubscribe } = nativeSubscribe();
        const hub = new WatchHub({ subscribe });
        const sibling = await hub.register({
            label: 'sibling',
            root: '/r',
            onEvents: () => {},
        });
        const failing = await hub.register({
            label: 'failing',
            root: '/r',
            onEvents: () => {},
            onError: (error, handle) => handle.startFallback(error),
            fallback: { intervalMs: 50, pollOnce: () => {} },
        });

        callbacks[0](new Error('boom'), []);
        await vi.advanceTimersByTimeAsync(0);
        expect(failing.mode).toBe('polling');
        expect(sibling.mode).toBe('native');
        expect(unsubscribe).not.toHaveBeenCalled();
        await hub.close();
    });

    it('rejects every joiner of a failed subscribe and subscribes afresh next time', async () => {
        const failing = vi.fn(() =>
            Promise.reject(new Error('native backend unavailable')),
        ) as unknown as typeof parcelWatcher.subscribe;
        const hub = new WatchHub({ subscribe: failing });
        const results = await Promise.allSettled([
            hub.register({ label: 'a', root: '/r', onEvents: () => {} }),
            hub.register({ label: 'b', root: '/r', onEvents: () => {} }),
        ]);
        expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
        expect(failing).toHaveBeenCalledOnce();

        await expect(
            hub.register({ label: 'c', root: '/r', onEvents: () => {} }),
        ).rejects.toThrow();
        expect(failing).toHaveBeenCalledTimes(2);
        await hub.close();
    });
});
