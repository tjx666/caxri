/**
 * Main-thread client for the lazy file token-count Web Worker, with a bounded LRU cache so switching back to a recently
 * viewed file renders its token count synchronously on the first frame without re-running either tokenizer.
 */
import { errorMessage } from '@caxri/protocol';

import type { FileTokenCountRequest, FileTokenCountResponse } from './file-token-count.worker';
import FileTokenCountWorker from './file-token-count.worker?worker';
import type { FileTokenCounts } from './file-token-metrics';
import { MAX_TOKEN_COUNT_CHARS } from './file-token-metrics';

const MAX_CACHE_ENTRIES = 16;
const MAX_CACHED_TEXT_CHARS = 512_000;

interface PendingCount {
    resolve(counts: FileTokenCounts): void;
    reject(error: Error): void;
}

interface CacheEntry {
    text: string;
    counts: FileTokenCounts;
}

const pending = new Map<number, PendingCount>();
const cache = new Map<string, CacheEntry>();

const clientState: {
    worker?: Worker;
    nextRequestId: number;
    /**
     * Set once the Worker fails to load or decode a reply: later requests return `undefined` instead of retrying a
     * broken Worker or hanging indefinitely.
     */
    hasWorkerFailed: boolean;
} = { nextRequestId: 1, hasWorkerFailed: false };

function tokenCountWorker(): Worker {
    if (clientState.worker) return clientState.worker;
    const created = new FileTokenCountWorker();
    created.addEventListener('message', (event: MessageEvent<FileTokenCountResponse>) => {
        const entry = pending.get(event.data.id);
        if (!entry) return;
        pending.delete(event.data.id);
        if ('error' in event.data) entry.reject(new Error(event.data.error));
        else entry.resolve(event.data.counts);
    });
    const failAll = () => {
        clientState.hasWorkerFailed = true;
        for (const entry of pending.values()) {
            entry.reject(new Error('File token count Worker failed'));
        }
        pending.clear();
    };
    created.addEventListener('error', failAll);
    created.addEventListener('messageerror', failAll);
    clientState.worker = created;
    return created;
}

function storeCacheEntry(cacheKey: string, text: string, counts: FileTokenCounts): void {
    if (text.length > MAX_CACHED_TEXT_CHARS) return;
    cache.delete(cacheKey);
    cache.set(cacheKey, { text, counts });
    while (cache.size > MAX_CACHE_ENTRIES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) break;
        cache.delete(oldestKey);
    }
}

/**
 * Reads cached counts without mutating LRU order, safe to call during React render.
 */
export function peekCachedFileTokenCounts(
    cacheKey: string,
    text: string,
): FileTokenCounts | undefined {
    const entry = cache.get(cacheKey);
    return entry?.text === text ? entry.counts : undefined;
}

/**
 * Reads the last cached counts for `cacheKey` regardless of text, so editing a cached file after a tab switch keeps the
 * previous count visible during debounce instead of flickering blank. Safe to call during React render.
 */
export function peekLastFileTokenCounts(cacheKey: string): FileTokenCounts | undefined {
    return clientState.hasWorkerFailed ? undefined : cache.get(cacheKey)?.counts;
}

/**
 * Returns cached counts synchronously when `cacheKey` holds the exact `text`, refreshing LRU order.
 */
function getCachedFileTokenCounts(cacheKey: string, text: string): FileTokenCounts | undefined {
    const entry = cache.get(cacheKey);
    if (entry?.text !== text) return undefined;
    cache.delete(cacheKey);
    cache.set(cacheKey, entry);
    return entry.counts;
}

/**
 * Counts tokens for `text` inside the lazy Web Worker. Returns `undefined` when the buffer exceeds
 * {@link MAX_TOKEN_COUNT_CHARS} or the Worker failed.
 */
export async function requestFileTokenCounts(
    text: string,
    cacheKey?: string,
): Promise<FileTokenCounts | undefined> {
    if (text.length === 0) return { claude: 0, openai: 0 };
    if (text.length > MAX_TOKEN_COUNT_CHARS || clientState.hasWorkerFailed) return undefined;
    if (cacheKey !== undefined) {
        const cached = getCachedFileTokenCounts(cacheKey, text);
        if (cached) return cached;
    }
    const id = clientState.nextRequestId;
    clientState.nextRequestId += 1;
    try {
        const counts = await new Promise<FileTokenCounts>((resolve, reject) => {
            pending.set(id, { resolve, reject });
            tokenCountWorker().postMessage({ id, text } satisfies FileTokenCountRequest);
        });
        if (cacheKey !== undefined) storeCacheEntry(cacheKey, text, counts);
        return counts;
    } catch (error) {
        console.warn('File token count failed', errorMessage(error, 'unknown error'));
        return undefined;
    }
}
