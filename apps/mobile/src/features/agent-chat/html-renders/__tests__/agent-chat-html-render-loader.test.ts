import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import type { MethodResult } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import {
    bytesToHex,
    createHtmlRenderCache,
    createSharedHtmlRenderFetcher,
    decodeBase64ToBytes,
    HTML_RENDER_CHUNK_CONCURRENCY,
    htmlRenderCacheKey,
    loadMobileChatHtmlRender,
} from '../agent-chat-html-render-loader';

type Chunk = NonNullable<MethodResult<'mobile.agentChat.readHtmlRender'>>;

function makeChunks(html: string, chunkLength = 24): Chunk[] {
    const bytes = Buffer.from(html, 'utf8');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const base64 = bytes.toString('base64');
    const parts: string[] = [];
    for (let offset = 0; offset < base64.length; offset += chunkLength) {
        parts.push(base64.slice(offset, offset + chunkLength));
    }
    if (parts.length === 0) parts.push('');
    return parts.map((data, chunkIndex) => ({
        renderId: 'htmlr-0123456789abcdef01234567',
        title: 'Summary card',
        height: 280,
        totalBytes: bytes.byteLength,
        sha256,
        chunkIndex,
        chunkCount: parts.length,
        data,
    }));
}

const sha256Hex = (bytes: Uint8Array): Promise<string> =>
    Promise.resolve(createHash('sha256').update(bytes).digest('hex'));

describe('decodeBase64ToBytes', () => {
    it('decodes UTF-8 and emoji bytes matching Node Buffer', () => {
        const source = '<!doctype html><html><body>你好 🚀</body></html>';
        const expected = Buffer.from(source, 'utf8');
        const decoded = decodeBase64ToBytes(expected.toString('base64'));
        expect(bytesToHex(decoded)).toBe(bytesToHex(expected));
        expect(new TextDecoder('utf-8', { fatal: true }).decode(decoded)).toBe(source);
    });

    it('rejects malformed base64 payloads', () => {
        expect(() => decodeBase64ToBytes('abc')).toThrow(/length/u);
        expect(() => decodeBase64ToBytes('a*==')).toThrow(/character/u);
        expect(() => decodeBase64ToBytes('AA==AAAA')).toThrow(/padding/u);
    });
});

describe('loadMobileChatHtmlRender', () => {
    it('reassembles multi-chunk UTF-8 HTML and verifies SHA-256', async () => {
        const html = '<!doctype html><html><body><h1>报告 📊</h1><p>OK</p></body></html>';
        const chunks = makeChunks(html, 16);
        expect(chunks.length).toBeGreaterThan(2);

        const readChunk = vi.fn((index: number) => Promise.resolve(chunks[index] ?? null));
        const loaded = await loadMobileChatHtmlRender({ readChunk, sha256Hex });

        expect(loaded).toEqual({
            renderId: 'htmlr-0123456789abcdef01234567',
            title: 'Summary card',
            height: 280,
            html,
        });
        expect(readChunk).toHaveBeenCalledTimes(chunks.length);
    });

    it('returns null when chunk 0 or a later chunk is missing', async () => {
        expect(
            await loadMobileChatHtmlRender({
                readChunk: () => Promise.resolve(null),
                sha256Hex,
            }),
        ).toBeNull();

        const chunks = makeChunks('<!doctype html><html><body>hello world</body></html>', 12);
        const result = await loadMobileChatHtmlRender({
            readChunk: (index) => Promise.resolve(index === 1 ? null : (chunks[index] ?? null)),
            sha256Hex,
        });
        expect(result).toBeNull();
    });

    it('fails when SHA-256, byte length, or chunk metadata drifts', async () => {
        const chunks = makeChunks('<!doctype html><html><body>hello world</body></html>', 16);
        await expect(
            loadMobileChatHtmlRender({
                readChunk: (index) => Promise.resolve(chunks[index] ?? null),
                sha256Hex: () => Promise.resolve('0'.repeat(64)),
            }),
        ).rejects.toThrow(/integrity/u);

        await expect(
            loadMobileChatHtmlRender({
                readChunk: (index) => {
                    const chunk = chunks[index];
                    return Promise.resolve({ ...chunk, totalBytes: chunk.totalBytes + 1 });
                },
                sha256Hex,
            }),
        ).rejects.toThrow(/byte size/u);

        await expect(
            loadMobileChatHtmlRender({
                readChunk: (index) => {
                    const chunk = chunks[index];
                    return Promise.resolve(
                        index === 1 ? { ...chunk, sha256: 'f'.repeat(64) } : chunk,
                    );
                },
                sha256Hex,
            }),
        ).rejects.toThrow(/changed/u);
    });

    it('aborts cleanly when AbortSignal fires', async () => {
        const controller = new AbortController();
        const chunks = makeChunks('<!doctype html><html><body>hello world</body></html>', 16);
        await expect(
            loadMobileChatHtmlRender({
                readChunk: (index) => {
                    if (index === 0) controller.abort();
                    return Promise.resolve(chunks[index] ?? null);
                },
                sha256Hex,
                signal: controller.signal,
            }),
        ).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('fetches remaining chunks concurrently up to HTML_RENDER_CHUNK_CONCURRENCY and reassembles out-of-order arrivals', async () => {
        const html = `<!doctype html><html><body>${Array.from({ length: 40 }, (_, index) => `<section data-i="${index}">区块 ${index}</section>`).join('')}</body></html>`;
        const chunks = makeChunks(html, 48);
        expect(chunks.length).toBeGreaterThan(8);

        let inFlight = 0;
        let maxInFlight = 0;
        const pending: Array<() => void> = [];
        const loadedPromise = loadMobileChatHtmlRender({
            readChunk: (index) => {
                if (index === 0) return Promise.resolve(chunks[0]);
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                return new Promise((resolve) => {
                    pending.push(() => {
                        inFlight -= 1;
                        resolve(chunks[index] ?? null);
                    });
                });
            },
            sha256Hex,
        });

        await vi.waitFor(() => expect(pending).toHaveLength(HTML_RENDER_CHUNK_CONCURRENCY));
        while (pending.length > 0) {
            // Release in reverse (LIFO) order to verify index-addressed reassembly.
            pending.pop()?.();
            // eslint-disable-next-line no-await-in-loop -- drains each wave of concurrent chunk promises in test time.
            await Promise.resolve();
        }

        const loaded = await loadedPromise;
        expect(maxInFlight).toBe(HTML_RENDER_CHUNK_CONCURRENCY);
        expect(loaded?.html).toBe(html);
    });
});

describe('createHtmlRenderCache', () => {
    it('returns cached cards and evicts the least recently read entry past maxEntries', () => {
        const cache = createHtmlRenderCache(2);
        const card = (id: string) => ({
            height: 240,
            html: `<p>${id}</p>`,
            renderId: id,
            title: id,
        });
        cache.set('one', card('one'));
        cache.set('two', card('two'));
        expect(cache.get('one')?.html).toBe('<p>one</p>');
        cache.set('three', card('three'));

        expect(cache.get('two')).toBeUndefined();
        expect(cache.get('one')?.html).toBe('<p>one</p>');
        expect(cache.get('three')?.html).toBe('<p>three</p>');
    });

    it('checks presence via has() without mutating LRU eviction order', () => {
        const cache = createHtmlRenderCache(2);
        const card = (id: string) => ({
            height: 240,
            html: `<p>${id}</p>`,
            renderId: id,
            title: id,
        });
        cache.set('one', card('one'));
        cache.set('two', card('two'));

        expect(cache.has('one')).toBe(true);
        expect(cache.has('missing')).toBe(false);
        // `one` stayed oldest because `has()` did not refresh recency.
        cache.set('three', card('three'));
        expect(cache.has('one')).toBe(false);
        expect(cache.has('two')).toBe(true);
        expect(cache.has('three')).toBe(true);
    });

    it('builds scoped cache keys only when scope and terminal exist', () => {
        expect(htmlRenderCacheKey('scope-1', 'term-1', 'render-1')).toBe('scope-1:term-1:render-1');
        expect(htmlRenderCacheKey(null, 'term-1', 'render-1')).toBeNull();
        expect(htmlRenderCacheKey('scope-1', undefined, 'render-1')).toBeNull();
    });
});

describe('createSharedHtmlRenderFetcher', () => {
    it('deduplicates concurrent loads, isolates per-caller aborts, and ignores stale results after clear', async () => {
        const cache = createHtmlRenderCache(4);
        const fetcher = createSharedHtmlRenderFetcher(cache);
        const firstDeferred = Promise.withResolvers<{
            renderId: string;
            title: string;
            html: string;
        }>();
        let capturedSignal: AbortSignal | undefined;
        const loader = vi.fn((signal: AbortSignal) => {
            capturedSignal = signal;
            return firstDeferred.promise;
        });

        const controllerA = new AbortController();
        const firstCall = fetcher.load('k1', loader, controllerA.signal);
        const secondCall = fetcher.load('k1', loader);
        expect(loader).toHaveBeenCalledTimes(1);

        controllerA.abort();
        await expect(firstCall).rejects.toMatchObject({ name: 'AbortError' });
        // A second caller still awaits the shared fetch, so the underlying loader signal stays active.
        expect(capturedSignal?.aborted).toBe(false);

        firstDeferred.resolve({ renderId: 'htmlr-1', title: 'Card', html: '<p>ok</p>' });
        await expect(secondCall).resolves.toEqual({
            renderId: 'htmlr-1',
            title: 'Card',
            html: '<p>ok</p>',
        });
        expect(cache.get('k1')?.html).toBe('<p>ok</p>');

        // Subsequent load resolves straight from cache without calling loader again.
        await expect(fetcher.load('k1', loader)).resolves.toEqual({
            renderId: 'htmlr-1',
            title: 'Card',
            html: '<p>ok</p>',
        });
        expect(loader).toHaveBeenCalledTimes(1);

        // Clearing mid-flight aborts the underlying loader signal and prevents stale pairing data from caching.
        const staleDeferred = Promise.withResolvers<{
            renderId: string;
            title: string;
            html: string;
        }>();
        let staleSignal: AbortSignal | undefined;
        const stalePromise = fetcher.load('k2', (signal) => {
            staleSignal = signal;
            return staleDeferred.promise;
        });
        cache.clear();
        fetcher.clear();
        expect(staleSignal?.aborted).toBe(true);
        staleDeferred.resolve({ renderId: 'htmlr-2', title: 'Stale', html: '<p>stale</p>' });
        await stalePromise;
        expect(cache.has('k2')).toBe(false);
    });

    it('aborts the underlying loader signal once every waiting caller aborts', async () => {
        const cache = createHtmlRenderCache(4);
        const fetcher = createSharedHtmlRenderFetcher(cache);
        const deferred = Promise.withResolvers<{
            renderId: string;
            title: string;
            html: string;
        }>();
        let loaderSignal: AbortSignal | undefined;
        const loader = vi.fn((signal: AbortSignal) => {
            loaderSignal = signal;
            return deferred.promise;
        });

        const controllerA = new AbortController();
        const controllerB = new AbortController();
        const callA = fetcher.load('k3', loader, controllerA.signal);
        const callB = fetcher.load('k3', loader, controllerB.signal);

        controllerA.abort();
        await expect(callA).rejects.toMatchObject({ name: 'AbortError' });
        expect(loaderSignal?.aborted).toBe(false);

        controllerB.abort();
        await expect(callB).rejects.toMatchObject({ name: 'AbortError' });
        expect(loaderSignal?.aborted).toBe(true);
    });
});
