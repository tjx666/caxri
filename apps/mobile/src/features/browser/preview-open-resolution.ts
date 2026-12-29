import { DUPLICATE_LINK_TAP_COOLDOWN_MS } from './browser-url';

/**
 * Coordinates an immediate `/browser` route transition with the asynchronous `mobile.preview.open` handshake that mints
 * its single-use local proxy URL. Tapping a Preview chip slides the browser up on the first frame while the computer
 * verifies the port and opens the listener; if the user dismisses the browser first, the failure callback is
 * suppressed.
 */

export interface PendingPreviewOpenInput {
    /**
     * Suppresses rapid duplicate taps on the same target within {@link DUPLICATE_LINK_TAP_COOLDOWN_MS} so double-tapping
     * a Preview chip neither mints two proxy tokens nor stacks two `/browser` modals.
     */
    dedupeKey?: string;
    onFailed?: () => void;
    open: () => Promise<{ url: string }>;
}

export interface PendingPreviewOpenHandle {
    promise: Promise<{ url: string } | null>;
    release: () => void;
    /**
     * Re-invokes `mobile.preview.open` for this preview while the browser screen stays mounted, returning `null` if the
     * entry was already released or the retry itself fails.
     */
    retry: () => Promise<{ url: string } | null>;
}

interface PendingPreviewEntry {
    cancelled: boolean;
    consumers: number;
    createdAt: number;
    onFailed?: () => void;
    open: () => Promise<{ url: string }>;
    releaseGeneration: number;
    settledPromise: Promise<{ url: string } | null>;
}

const MAX_PENDING_PREVIEW_OPENS = 8;
const PENDING_PREVIEW_TTL_MS = 30_000;

export const createPendingPreviewOpenStore = (options: { now?: () => number } = {}) => {
    const now = options.now ?? Date.now;
    const entries = new Map<string, PendingPreviewEntry>();
    const recentStartsByKey = new Map<string, number>();
    let sequence = 0;

    const prune = (currentTime: number): void => {
        for (const [key, startedAt] of recentStartsByKey)
            if (currentTime - startedAt >= DUPLICATE_LINK_TAP_COOLDOWN_MS)
                recentStartsByKey.delete(key);
        for (const [key, entry] of entries)
            if (currentTime - entry.createdAt >= PENDING_PREVIEW_TTL_MS) {
                entry.cancelled = true;
                entries.delete(key);
            }
        while (entries.size >= MAX_PENDING_PREVIEW_OPENS) {
            const oldest = entries.keys().next().value;
            if (oldest === undefined) break;
            const entry = entries.get(oldest);
            if (entry) entry.cancelled = true;
            entries.delete(oldest);
        }
    };

    const runOpen = (entry: PendingPreviewEntry): Promise<{ url: string } | null> =>
        (async () => {
            try {
                const resolved = await entry.open();
                return entry.cancelled ? null : resolved;
            } catch {
                if (!entry.cancelled) entry.onFailed?.();
                return null;
            }
        })();

    return {
        /**
         * Binds a `/browser` screen mount to the in-flight preview open. Cancellation is deferred to a microtask when
         * the last consumer releases so a synchronous React StrictMode unmount/remount reclaims the entry cleanly,
         * while a real dismissal cancels before late rejections fire `onFailed`.
         */
        acquire: (id: string): PendingPreviewOpenHandle => {
            const entry = entries.get(id);
            if (!entry || entry.cancelled)
                return {
                    promise: Promise.resolve(null),
                    release: () => {},
                    retry: () => Promise.resolve(null),
                };
            entry.consumers += 1;
            entry.releaseGeneration += 1;
            let isReleased = false;
            return {
                promise: entry.settledPromise,
                release: () => {
                    if (isReleased) return;
                    isReleased = true;
                    entry.consumers -= 1;
                    if (entry.consumers > 0) return;
                    const generationAtRelease = entry.releaseGeneration;
                    queueMicrotask(() => {
                        if (entry.consumers > 0 || entry.releaseGeneration !== generationAtRelease)
                            return;
                        entry.cancelled = true;
                        entries.delete(id);
                    });
                },
                retry: () => {
                    if (isReleased || entry.cancelled) return Promise.resolve(null);
                    entry.settledPromise = runOpen(entry);
                    return entry.settledPromise;
                },
            };
        },
        cancel: (id: string): void => {
            const entry = entries.get(id);
            if (!entry) return;
            entry.cancelled = true;
            entries.delete(id);
        },
        clear: (): void => {
            for (const entry of entries.values()) entry.cancelled = true;
            entries.clear();
            recentStartsByKey.clear();
        },
        start: (input: PendingPreviewOpenInput): string | null => {
            const currentTime = now();
            prune(currentTime);
            if (input.dedupeKey !== undefined) {
                const previousAt = recentStartsByKey.get(input.dedupeKey);
                if (
                    previousAt !== undefined &&
                    currentTime - previousAt < DUPLICATE_LINK_TAP_COOLDOWN_MS
                )
                    return null;
                recentStartsByKey.set(input.dedupeKey, currentTime);
            }
            sequence += 1;
            const id = `preview-${sequence}`;
            const entry: PendingPreviewEntry = {
                cancelled: false,
                consumers: 0,
                createdAt: currentTime,
                onFailed: input.onFailed,
                open: input.open,
                releaseGeneration: 0,
                settledPromise: Promise.resolve(null),
            };
            entry.settledPromise = runOpen(entry);
            entries.set(id, entry);
            return id;
        },
    };
};

export const pendingPreviewOpenStore = createPendingPreviewOpenStore();
