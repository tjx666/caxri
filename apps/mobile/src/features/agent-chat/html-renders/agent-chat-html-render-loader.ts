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

/**
 * Fetches every chunk of one immutable HTML card sequentially, verifies total byte length and SHA-256 digest, and
 * decodes UTF-8 strictly. Returns `null` when the card is no longer available or access was revoked.
 */
export async function loadMobileChatHtmlRender(input: {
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
    const parts = [first.data];
    for (let chunkIndex = 1; chunkIndex < first.chunkCount; chunkIndex += 1) {
        // The Server streams one immutable card snapshot in order to stay within Mobile frame limits.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        const next = await input.readChunk(chunkIndex); // eslint-disable-line no-await-in-loop
        throwIfAborted(input.signal);
        if (next === null) return null;
        if (
            next.renderId !== first.renderId ||
            next.chunkIndex !== chunkIndex ||
            next.chunkCount !== first.chunkCount ||
            next.totalBytes !== first.totalBytes ||
            next.sha256 !== first.sha256
        ) {
            throw new Error('HTML card changed while loading');
        }
        parts.push(next.data);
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
