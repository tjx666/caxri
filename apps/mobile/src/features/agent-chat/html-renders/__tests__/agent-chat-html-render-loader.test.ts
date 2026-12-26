import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import type { MethodResult } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import {
    bytesToHex,
    decodeBase64ToBytes,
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
});
