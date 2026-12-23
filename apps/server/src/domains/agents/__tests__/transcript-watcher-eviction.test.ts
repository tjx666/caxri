import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type parcelWatcher from '@parcel/watcher';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WatchHub } from '../../watch';
import { AgentTranscriptWatcher } from '../transcript-watcher';

type SubscribeCallback = Parameters<typeof parcelWatcher.subscribe>[1];

const directories: string[] = [];

async function transcriptFixture(): Promise<string> {
    const baseRoot = await mkdtemp(join(tmpdir(), 'caxri-transcript-watcher-eviction-'));
    directories.push(baseRoot);
    const root = join(baseRoot, 'project');
    await mkdir(root);
    const path = join(root, 'session.jsonl');
    await writeFile(path, '{"message":"initial"}\n');
    return path;
}

function nativeSubscribe() {
    const callbacks: SubscribeCallback[] = [];
    const unsubscribe = vi.fn(() => Promise.resolve());
    const subscribe = vi.fn((_root: string, callback: SubscribeCallback) => {
        callbacks.push(callback);
        return Promise.resolve({ unsubscribe });
    }) as unknown as typeof parcelWatcher.subscribe;
    return { callbacks, subscribe, unsubscribe };
}

function transcriptLocation(path: string, root = dirname(path), baseRoot = dirname(root)) {
    return { baseRoot, path, root };
}

function watchedEntryIds(watcher: AgentTranscriptWatcher): string[] {
    const entries = (watcher as unknown as { entries: Map<string, unknown> }).entries;
    return entries
        .keys()
        .toArray()
        .toSorted((left, right) => left.localeCompare(right));
}

afterEach(async () => {
    const cleanupDirectories = [...directories];
    directories.length = 0;
    await Promise.all(cleanupDirectories.map((directory) => rm(directory, { recursive: true })));
});

describe('AgentTranscriptWatcher Desktop LRU eviction', () => {
    it('evicts the least-recently-watched Desktop entry without forgetting it or evicting Mobile watches', async () => {
        const path = await transcriptFixture();
        const { subscribe } = nativeSubscribe();
        const watchHub = new WatchHub({ subscribe });
        const onForgetTerminal = vi.fn();
        const watcher = new AgentTranscriptWatcher({
            emit: vi.fn(),
            locationForTerminal: () => transcriptLocation(path),
            maxDesktopWatches: 2,
            onForgetTerminal,
            terminalIdsForSession: () => [],
            watchHub,
        });

        await watcher.watch('desktop-1');
        await watcher.watch('desktop-2');
        await watcher.watchMobile('desktop-1');
        // Refresh desktop-2 so desktop-1 is oldest (but pinned by Mobile).
        await watcher.watch('desktop-2');
        // Adding desktop-3 exceeds maxDesktopWatches (2): desktop-1 is pinned by Mobile, so desktop-2 is evicted.
        await watcher.watch('desktop-3');

        expect(onForgetTerminal).not.toHaveBeenCalled();
        expect(watchedEntryIds(watcher)).toEqual(['desktop-1', 'desktop-3']);

        // Re-watching desktop-2 re-installs it cleanly and evicts desktop-3 (oldest non-Mobile watch).
        await watcher.watch('desktop-2');
        expect(watchedEntryIds(watcher)).toEqual(['desktop-1', 'desktop-2']);

        await watcher.close();
        await watchHub.close();
    });

    it('keeps the newly watched Desktop entry when all older entries are pinned by Mobile, then trims on unwatchMobile', async () => {
        const path = await transcriptFixture();
        const { subscribe } = nativeSubscribe();
        const watchHub = new WatchHub({ subscribe });
        const onForgetTerminal = vi.fn();
        const watcher = new AgentTranscriptWatcher({
            emit: vi.fn(),
            locationForTerminal: () => transcriptLocation(path),
            maxDesktopWatches: 2,
            onForgetTerminal,
            terminalIdsForSession: () => [],
            watchHub,
        });

        await watcher.watch('desktop-1');
        await watcher.watch('desktop-2');
        await watcher.watchMobile('desktop-1');
        await watcher.watchMobile('desktop-2');

        // All existing entries are pinned by Mobile, so desktop-3 must remain watched instead of self-evicting.
        await watcher.watch('desktop-3');
        expect(watchedEntryIds(watcher)).toEqual(['desktop-1', 'desktop-2', 'desktop-3']);

        // Dropping the Mobile pin trims the oldest excess Desktop watch immediately.
        watcher.unwatchMobile('desktop-1');
        expect(watchedEntryIds(watcher)).toEqual(['desktop-2', 'desktop-3']);
        expect(onForgetTerminal).not.toHaveBeenCalled();

        await watcher.close();
        await watchHub.close();
    });
});
