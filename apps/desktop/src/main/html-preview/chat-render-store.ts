import { Buffer } from 'node:buffer';
import { randomBytes, randomUUID } from 'node:crypto';

import type {
    HtmlRenderReadResult,
    MethodResult,
    ServerOperationParameters,
} from '@caxri/protocol';
import { HTML_PREVIEW_SCHEME, HTML_RENDER_CSP, injectHtmlRenderBootstrap } from '@caxri/protocol';

const MAX_CHAT_RENDERS = 64;
const MAX_CHAT_RENDER_STORE_BYTES = 64 * 1024 * 1024;
const CHAT_RENDER_HOST_PREFIX = 'render-';
const CHAT_RENDER_PATH = '/render.html';

interface ChatRenderEntry {
    host: string;
    environmentId: string;
    windowId: number;
    body: Buffer;
    byteSize: number;
}

const storeState = {
    entries: new Map<string, ChatRenderEntry>(),
    totalBytes: 0,
};

function deleteEntry(host: string): void {
    const entry = storeState.entries.get(host);
    if (!entry) return;
    storeState.entries.delete(host);
    storeState.totalBytes -= entry.byteSize;
}

export function isChatRenderHost(hostname: string): boolean {
    return hostname.startsWith(CHAT_RENDER_HOST_PREFIX);
}

/**
 * Registers one single-document HTML card snapshot under an unguessable `render-<hex>` host scoped to a window and
 * environment. Oldest LRU entries are evicted when the entry count or byte budget is exceeded.
 */
export function registerChatRender(input: {
    environmentId: string;
    windowId: number;
    html: string;
}): string {
    const body = Buffer.from(input.html, 'utf8');
    const byteSize = body.byteLength;
    while (
        storeState.entries.size > 0 &&
        (storeState.entries.size >= MAX_CHAT_RENDERS ||
            storeState.totalBytes + byteSize > MAX_CHAT_RENDER_STORE_BYTES)
    ) {
        const oldest = storeState.entries.keys().next().value;
        if (oldest === undefined) break;
        deleteEntry(oldest);
    }
    const host = `${CHAT_RENDER_HOST_PREFIX}${randomBytes(12).toString('hex')}`;
    storeState.entries.set(host, {
        host,
        environmentId: input.environmentId,
        windowId: input.windowId,
        body,
        byteSize,
    });
    storeState.totalBytes += byteSize;
    return `${HTML_PREVIEW_SCHEME}://${host}${CHAT_RENDER_PATH}`;
}

/**
 * Serves only `/render.html` for a registered `render-<hex>` host under strict offline CSP headers. Any sibling path or
 * unknown host returns 404, and CORS stays closed so no cross-origin fetch can read the snapshot.
 */
export function chatRenderResponse(url: URL): Response {
    if (url.pathname !== CHAT_RENDER_PATH) return new Response(null, { status: 404 });
    const entry = storeState.entries.get(url.hostname);
    if (!entry) return new Response(null, { status: 404 });
    storeState.entries.delete(url.hostname);
    storeState.entries.set(url.hostname, entry);
    return new Response(new Uint8Array(entry.body), {
        status: 200,
        headers: {
            'cache-control': 'no-store',
            'content-length': String(entry.byteSize),
            'content-security-policy': HTML_RENDER_CSP,
            'content-type': 'text/html; charset=utf-8',
            'referrer-policy': 'no-referrer',
            'x-content-type-options': 'nosniff',
        },
    });
}

/**
 * Main's half of `htmlPreview.chatRenderUrl`: reads the authorized snapshot through the active environment's Server
 * Core connection, injects the trusted bootstrap with a fresh `instanceId`, and registers it for the calling window.
 */
export async function resolveChatRenderUrl(input: {
    environmentId: string;
    windowId: number;
    params: ServerOperationParameters<'agentChat.readHtmlRender'>;
    readRender: (
        parameters: ServerOperationParameters<'agentChat.readHtmlRender'>,
    ) => Promise<HtmlRenderReadResult>;
}): Promise<MethodResult<'htmlPreview.chatRenderUrl'>> {
    const snapshot = await input.readRender(input.params);
    const instanceId = randomUUID();
    const html = injectHtmlRenderBootstrap(snapshot.html, {
        instanceId,
        includeCspMeta: true,
    });
    const url = registerChatRender({
        environmentId: input.environmentId,
        windowId: input.windowId,
        html,
    });
    return { url, instanceId };
}

export function evictChatRendersForWindow(windowId: number): void {
    for (const [host, entry] of storeState.entries) {
        if (entry.windowId === windowId) deleteEntry(host);
    }
}

export function evictChatRendersForEnvironment(environmentId: string): void {
    for (const [host, entry] of storeState.entries) {
        if (entry.environmentId === environmentId) deleteEntry(host);
    }
}

export function clearChatRendersForTesting(): void {
    storeState.entries.clear();
    storeState.totalBytes = 0;
}
