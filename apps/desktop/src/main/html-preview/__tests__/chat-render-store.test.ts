import { HTML_RENDER_CSP } from '@caxri/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => ({ protocol: { handle: vi.fn() } }));
vi.mock('electron', () => electronMock);

const externalDocuments = vi.hoisted(() => ({
    externalDocumentPath: vi.fn<(id: string) => Promise<string>>(),
}));
vi.mock('../../external-documents/registry', () => externalDocuments);

import {
    chatRenderResponse,
    clearChatRendersForTesting,
    evictChatRendersForEnvironment,
    evictChatRendersForWindow,
    isChatRenderHost,
    registerChatRender,
    resolveChatRenderUrl,
} from '../chat-render-store';
import { clearHtmlPreviewGrantsForTesting, htmlPreviewResponse } from '../protocol';

beforeEach(() => {
    clearChatRendersForTesting();
    clearHtmlPreviewGrantsForTesting();
});

describe('chat-render-store', () => {
    it('serves only /render.html with strict offline CSP headers and no CORS header', async () => {
        const url = registerChatRender({
            environmentId: 'local',
            windowId: 1,
            html: '<!doctype html><html><body>Hello</body></html>',
        });
        expect(url).toMatch(/^caxri-html:\/\/render-[\da-f]{24}\/render\.html$/);
        const parsed = new URL(url);
        expect(isChatRenderHost(parsed.hostname)).toBe(true);
        expect(isChatRenderHost('0123456789abcdef01234567')).toBe(false);

        const response = await htmlPreviewResponse({ url } as Request);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
        expect(response.headers.get('content-security-policy')).toBe(HTML_RENDER_CSP);
        expect(response.headers.get('referrer-policy')).toBe('no-referrer');
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
        expect(response.headers.get('access-control-allow-origin')).toBeNull();
        expect(await response.text()).toBe('<!doctype html><html><body>Hello</body></html>');

        expect(chatRenderResponse(new URL('/other.js', url)).status).toBe(404);
        expect(chatRenderResponse(new URL('/../x', url)).status).toBe(404);
        expect(chatRenderResponse(new URL('/', url)).status).toBe(404);
        expect(
            chatRenderResponse(new URL('caxri-html://render-000000000000000000000000/render.html'))
                .status,
        ).toBe(404);
    });

    it('evicts least-recently-used entries past the 64-entry limit', () => {
        const kept = registerChatRender({
            environmentId: 'local',
            windowId: 1,
            html: '<!doctype html><html><body>kept</body></html>',
        });
        const firstDropped = registerChatRender({
            environmentId: 'local',
            windowId: 1,
            html: '<!doctype html><html><body>dropped</body></html>',
        });
        for (let index = 0; index < 63; index += 1) {
            expect(chatRenderResponse(new URL(kept)).status).toBe(200);
            registerChatRender({
                environmentId: 'local',
                windowId: 1,
                html: `<!doctype html><html><body>${index}</body></html>`,
            });
        }
        expect(chatRenderResponse(new URL(kept)).status).toBe(200);
        expect(chatRenderResponse(new URL(firstDropped)).status).toBe(404);
    });

    it('evicts entries past the 64 MiB byte budget', () => {
        const chunk = 'a'.repeat(4 * 1024 * 1024);
        const urls: string[] = [];
        for (let index = 0; index < 17; index += 1) {
            urls.push(
                registerChatRender({
                    environmentId: 'local',
                    windowId: 1,
                    html: chunk,
                }),
            );
        }
        expect(chatRenderResponse(new URL(urls[0])).status).toBe(404);
        const latestUrl = urls.at(-1)!;
        expect(chatRenderResponse(new URL(latestUrl)).status).toBe(200);
    });

    it('evicts entries by windowId and environmentId independently', () => {
        const localWin1 = registerChatRender({ environmentId: 'local', windowId: 1, html: '1' });
        const localWin2 = registerChatRender({ environmentId: 'local', windowId: 2, html: '2' });
        const sshWin2 = registerChatRender({
            environmentId: 'user@host:22',
            windowId: 2,
            html: '3',
        });

        evictChatRendersForWindow(1);
        expect(chatRenderResponse(new URL(localWin1)).status).toBe(404);
        expect(chatRenderResponse(new URL(localWin2)).status).toBe(200);
        expect(chatRenderResponse(new URL(sshWin2)).status).toBe(200);

        evictChatRendersForEnvironment('user@host:22');
        expect(chatRenderResponse(new URL(sshWin2)).status).toBe(404);
        expect(chatRenderResponse(new URL(localWin2)).status).toBe(200);
    });

    it('injects bootstrap with instanceId while keeping doctype at byte zero', async () => {
        const readRender = vi.fn().mockResolvedValue({
            renderId: 'htmlr-0123456789abcdef01234567',
            title: 'Summary',
            html: '<!doctype html><html><head></head><body>ok</body></html>',
            byteSize: 56,
            createdAt: 1,
        });
        const result = await resolveChatRenderUrl({
            environmentId: 'local',
            windowId: 7,
            params: {
                terminalId: 'term-1',
                renderId: 'htmlr-0123456789abcdef01234567',
            },
            readRender,
        });

        expect(readRender).toHaveBeenCalledWith({
            terminalId: 'term-1',
            renderId: 'htmlr-0123456789abcdef01234567',
        });
        expect(result.instanceId.length).toBeGreaterThan(0);
        const body = await chatRenderResponse(new URL(result.url)).text();
        expect(body.startsWith('<!doctype html>')).toBe(true);
        expect(body).toContain(result.instanceId);
        expect(body).toContain('data-caxri-html-render-bootstrap');
        expect(body).toContain('http-equiv="Content-Security-Policy"');
    });
});
