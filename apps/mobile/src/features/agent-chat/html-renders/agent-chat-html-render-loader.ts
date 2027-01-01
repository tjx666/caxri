import type { MethodResult } from '@caxri/protocol';

type HtmlRenderChunk = MethodResult<'mobile.agentChat.readHtmlRender'>;

export interface LoadedMobileChatHtmlRender {
    renderId: string;
    title: string;
    height?: number;
    html: string;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Uint8Array(128).fill(255);
for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
    BASE64_LOOKUP[BASE64_ALPHABET.codePointAt(index) ?? 0] = index;
}

class HtmlRenderAbortError extends Error {
    override readonly name = 'AbortError';
}

function createAbortError(): Error {
    return new HtmlRenderAbortError('HTML card load cancelled');
}

function throwIfAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) throw createAbortError();
}

/**
 * Pure RFC 4648 base64 decoder compatible with Hermes (which has no Node `Buffer` or `Uint8Array.fromBase64`).
 */
export function decodeBase64ToBytes(input: string): Uint8Array {
    if (input.length === 0) return new Uint8Array(0);
    if (input.length % 4 !== 0) {
        throw new Error('Invalid base64 payload length');
    }
    const padding = input.endsWith('==') ? 2 : input.endsWith('=') ? 1 : 0;
    const outputLength = (input.length / 4) * 3 - padding;
    const bytes = new Uint8Array(outputLength);
    let writeIndex = 0;
    for (let index = 0; index < input.length; index += 4) {
        const c0 = input.codePointAt(index) ?? 0;
        const c1 = input.codePointAt(index + 1) ?? 0;
        const c2 = input.codePointAt(index + 2) ?? 0;
        const c3 = input.codePointAt(index + 3) ?? 0;
        const v0 = c0 < 128 ? BASE64_LOOKUP[c0] : 255;
        const v1 = c1 < 128 ? BASE64_LOOKUP[c1] : 255;
        const v2 = c2 === 61 ? 0 : c2 < 128 ? BASE64_LOOKUP[c2] : 255;
        const v3 = c3 === 61 ? 0 : c3 < 128 ? BASE64_LOOKUP[c3] : 255;
        if (v0 === 255 || v1 === 255 || v2 === 255 || v3 === 255) {
            throw new Error('Invalid base64 character');
        }
        const isLast = index + 4 === input.length;
        if (!isLast && (c2 === 61 || c3 === 61)) {
            throw new Error('Unexpected base64 padding');
        }
        const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
        bytes[writeIndex] = (triple >> 16) & 0xff;
        writeIndex += 1;
        if (c2 !== 61 && writeIndex < outputLength) {
            bytes[writeIndex] = (triple >> 8) & 0xff;
            writeIndex += 1;
        }
        if (c3 !== 61 && writeIndex < outputLength) {
            bytes[writeIndex] = triple & 0xff;
            writeIndex += 1;
        }
    }
    return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
    let hex = '';
    for (const byte of bytes) {
        hex += byte.toString(16).padStart(2, '0');
    }
    return hex;
}

export const HTML_RENDER_CHUNK_CONCURRENCY = 4;

export interface HtmlRenderCache {
    clear(): void;
    get(key: string): LoadedMobileChatHtmlRender | undefined;
    /**
     * Non-mutating presence check so list rows can reflect offline availability without altering LRU recency.
     */
    has(key: string): boolean;
    set(key: string, value: LoadedMobileChatHtmlRender): void;
}

/**
 * Shared cache key format for one immutable HTML visual card scoped to the current pairing and terminal.
 */
export function htmlRenderCacheKey(
    connectionScopeKey: string | null,
    terminalId: string | undefined,
    renderId: string,
): string | null {
    return connectionScopeKey !== null && terminalId
        ? `${connectionScopeKey}:${terminalId}:${renderId}`
        : null;
}

/**
 * Bounded LRU cache for immutable HTML visual cards (`renderId` content never mutates once published), so reopening a
 * card in a Chat avoids re-transferring and re-hashing every chunk over the Relay.
 */
export function createHtmlRenderCache(maxEntries = 16): HtmlRenderCache {
    const entries = new Map<string, LoadedMobileChatHtmlRender>();
    return {
        clear: () => entries.clear(),
        get: (key) => {
            const found = entries.get(key);
            if (!found) return;
            entries.delete(key);
            entries.set(key, found);
            return found;
        },
        has: (key) => entries.has(key),
        set: (key, value) => {
            if (entries.has(key)) entries.delete(key);
            else if (entries.size >= maxEntries) {
                const oldestKey = entries.keys().next().value;
                if (oldestKey !== undefined) entries.delete(oldestKey);
            }
            entries.set(key, value);
        },
    };
}

export const mobileHtmlRenderCache = createHtmlRenderCache();

export interface SharedHtmlRenderFetcher {
    clear(): void;
    load(
        cacheKey: string,
        loader: (signal: AbortSignal) => Promise<LoadedMobileChatHtmlRender | null>,
        signal?: AbortSignal,
    ): Promise<LoadedMobileChatHtmlRender | null>;
}

interface InFlightHtmlRender {
    activeCallers: number;
    controller: AbortController;
    promise: Promise<LoadedMobileChatHtmlRender | null>;
}

async function raceWithAbort<T>(
    promise: Promise<T>,
    signal: AbortSignal | undefined,
    onCallerAbort?: () => void,
): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) {
        onCallerAbort?.();
        throw createAbortError();
    }
    let onAbort: (() => void) | undefined;
    const abortPromise = new Promise<never>((_resolve, reject) => {
        onAbort = (): void => {
            onCallerAbort?.();
            reject(createAbortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
        return await Promise.race([promise, abortPromise]);
    } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
    }
}

/**
 * Deduplicates concurrent chunk loads for the same immutable HTML card (for example when a user taps fullscreen while
 * the inline card is still fetching chunks) and writes verified snapshots into `cache`. Each entry owns an internal
 * `AbortController` forwarded to `loader` so `clear()` or all callers aborting cancels remaining Relay chunk RPCs, and
 * a generation counter ensures a stale fetch never populates a cleared cache.
 */
export function createSharedHtmlRenderFetcher(cache: HtmlRenderCache): SharedHtmlRenderFetcher {
    const inFlight = new Map<string, InFlightHtmlRender>();
    let generation = 0;

    return {
        clear: () => {
            generation += 1;
            for (const entry of inFlight.values()) {
                entry.controller.abort();
            }
            inFlight.clear();
        },
        load: (cacheKey, loader, signal) => {
            if (signal?.aborted) return Promise.reject(createAbortError());
            const cached = cache.get(cacheKey);
            if (cached) return Promise.resolve(cached);
            let entry = inFlight.get(cacheKey);
            if (!entry) {
                const startGeneration = generation;
                const controller = new AbortController();
                const currentEntry: InFlightHtmlRender = {
                    activeCallers: 0,
                    controller,
                    promise: Promise.resolve(null),
                };
                const run = async (): Promise<LoadedMobileChatHtmlRender | null> => {
                    try {
                        const loaded = await loader(controller.signal);
                        if (loaded && generation === startGeneration) {
                            cache.set(cacheKey, loaded);
                        }
                        return loaded;
                    } finally {
                        if (inFlight.get(cacheKey) === currentEntry) {
                            inFlight.delete(cacheKey);
                        }
                    }
                };
                currentEntry.promise = run();
                entry = currentEntry;
                inFlight.set(cacheKey, entry);
            }
            const activeEntry = entry;
            activeEntry.activeCallers += 1;
            return raceWithAbort(activeEntry.promise, signal, () => {
                activeEntry.activeCallers -= 1;
                if (activeEntry.activeCallers <= 0) {
                    if (inFlight.get(cacheKey) === activeEntry) {
                        inFlight.delete(cacheKey);
                    }
                    activeEntry.controller.abort();
                }
            });
        },
    };
}

export const mobileHtmlRenderFetcher = createSharedHtmlRenderFetcher(mobileHtmlRenderCache);

/**
 * Fetches every chunk of one immutable HTML card with bounded concurrency after chunk 0 announces `chunkCount`,
 * verifies total byte length and SHA-256 digest, and decodes UTF-8 strictly. Returns `null` when the card is no longer
 * available or access was revoked.
 */
export async function loadMobileChatHtmlRender(input: {
    concurrency?: number;
    readChunk: (chunkIndex: number) => Promise<HtmlRenderChunk>;
    sha256Hex: (bytes: Uint8Array) => Promise<string>;
    signal?: AbortSignal;
}): Promise<LoadedMobileChatHtmlRender | null> {
    throwIfAborted(input.signal);
    const first = await input.readChunk(0);
    throwIfAborted(input.signal);
    if (first === null) return null;
    if (first.chunkIndex !== 0 || first.chunkCount < 1) {
        throw new Error('Invalid HTML card chunk metadata');
    }
    const parts = Array.from<string>({ length: first.chunkCount });
    parts[0] = first.data;
    if (first.chunkCount > 1) {
        const workerCount = Math.min(
            Math.max(1, Math.trunc(input.concurrency ?? HTML_RENDER_CHUNK_CONCURRENCY)),
            first.chunkCount - 1,
        );
        const state = { isMissing: false, nextIndex: 1 };
        const worker = async (): Promise<void> => {
            while (!state.isMissing) {
                throwIfAborted(input.signal);
                const chunkIndex = state.nextIndex;
                if (chunkIndex >= first.chunkCount) return;
                state.nextIndex += 1;
                // react-doctor-disable-next-line react-doctor/async-await-in-loop -- bounded worker pool pulls the next chunk index after each frame finishes.
                const next = await input.readChunk(chunkIndex); // eslint-disable-line no-await-in-loop
                throwIfAborted(input.signal);
                if (next === null) {
                    state.isMissing = true;
                    return;
                }
                if (
                    next.renderId !== first.renderId ||
                    next.chunkIndex !== chunkIndex ||
                    next.chunkCount !== first.chunkCount ||
                    next.totalBytes !== first.totalBytes ||
                    next.sha256 !== first.sha256
                ) {
                    throw new Error('HTML card changed while loading');
                }
                parts[chunkIndex] = next.data;
            }
        };
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
        if (state.isMissing) return null;
    }
    const bytes = decodeBase64ToBytes(parts.join(''));
    if (bytes.byteLength !== first.totalBytes) {
        throw new Error('HTML card byte size mismatch');
    }
    const actualHash = (await input.sha256Hex(bytes)).toLowerCase();
    throwIfAborted(input.signal);
    if (actualHash !== first.sha256.toLowerCase()) {
        throw new Error('HTML card integrity check failed');
    }
    const html = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return {
        renderId: first.renderId,
        title: first.title,
        ...(first.height !== undefined && { height: first.height }),
        html,
    };
}
