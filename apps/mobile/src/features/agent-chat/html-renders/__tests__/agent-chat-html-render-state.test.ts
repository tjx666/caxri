import { describe, expect, it } from 'vitest';

import {
    htmlRenderListSubtitleKey,
    isAllowedHtmlRenderFrameUrl,
    nextHtmlRenderCrashOutcome,
    resolveHtmlRenderModalState,
    resolveHtmlRenderRetryMode,
    resolveHtmlRenderStateCopy,
} from '../agent-chat-html-render-state';

const CACHED_CARD = {
    height: 320,
    html: '<!doctype html><html><body>cached</body></html>',
    renderId: 'htmlr-cached-1',
    title: 'Cached card',
};

describe('htmlRenderListSubtitleKey', () => {
    it('keeps Visual card when offline if the card is cached, and shows offline only when uncached', () => {
        expect(htmlRenderListSubtitleKey({ isCached: false, isConnected: true })).toBe(
            'chat.htmlRender.tapToView',
        );
        expect(htmlRenderListSubtitleKey({ isCached: true, isConnected: false })).toBe(
            'chat.htmlRender.tapToView',
        );
        expect(htmlRenderListSubtitleKey({ isCached: false, isConnected: false })).toBe(
            'chat.htmlRender.cardOffline',
        );
    });
});

describe('nextHtmlRenderCrashOutcome', () => {
    it('reloads once on first crash and marks crashed on second crash', () => {
        expect(nextHtmlRenderCrashOutcome(0)).toEqual({
            hasCrashed: false,
            nextCrashCount: 1,
            shouldReload: true,
        });
        expect(nextHtmlRenderCrashOutcome(1)).toEqual({
            hasCrashed: true,
            nextCrashCount: 1,
            shouldReload: false,
        });
    });
});

describe('resolveHtmlRenderModalState', () => {
    it('surfaces error on online cached double crash instead of masking it behind cached HTML', () => {
        expect(
            resolveHtmlRenderModalState({
                asyncState: undefined,
                cached: CACHED_CARD,
                canFetch: true,
                hasRenderCrashed: true,
                requestKey: 'scope:term:htmlr-cached-1:0',
            }),
        ).toEqual({ status: 'error' });
    });

    it('surfaces error on offline cached double crash and recovers directly from cache after Retry', () => {
        const crashed = resolveHtmlRenderModalState({
            asyncState: undefined,
            cached: CACHED_CARD,
            canFetch: false,
            hasRenderCrashed: true,
            requestKey: null,
        });
        expect(crashed).toEqual({ status: 'error' });

        // Retry rebuilds the WebView from cached HTML without refetching over the network.
        expect(resolveHtmlRenderRetryMode({ hasCached: true })).toBe('rebuild-webview');
        const recovered = resolveHtmlRenderModalState({
            asyncState: undefined,
            cached: CACHED_CARD,
            canFetch: false,
            hasRenderCrashed: false,
            requestKey: null,
        });
        expect(recovered).toEqual({
            html: CACHED_CARD.html,
            instanceId: 'htmlr-cached-1-cached',
            status: 'ready',
        });
    });

    it('reports offline when uncached and disconnected, and uses refetch retry mode', () => {
        expect(resolveHtmlRenderRetryMode({ hasCached: false })).toBe('refetch');
        expect(
            resolveHtmlRenderModalState({
                asyncState: undefined,
                cached: undefined,
                canFetch: false,
                hasRenderCrashed: false,
                requestKey: null,
            }),
        ).toEqual({ status: 'offline' });
    });

    it('returns asyncState when matching requestKey and loading otherwise', () => {
        expect(
            resolveHtmlRenderModalState({
                asyncState: { key: 'scope:term:r1:0', state: { status: 'missing' } },
                cached: undefined,
                canFetch: true,
                hasRenderCrashed: false,
                requestKey: 'scope:term:r1:0',
            }),
        ).toEqual({ status: 'missing' });
        expect(
            resolveHtmlRenderModalState({
                asyncState: { key: 'scope:term:r1:0', state: { status: 'error' } },
                cached: undefined,
                canFetch: true,
                hasRenderCrashed: false,
                requestKey: 'scope:term:r1:1',
            }),
        ).toEqual({ status: 'loading' });
    });
});

describe('isAllowedHtmlRenderFrameUrl and resolveHtmlRenderStateCopy', () => {
    it('allows only about:blank and about:srcdoc URLs', () => {
        expect(isAllowedHtmlRenderFrameUrl('about:blank')).toBe(true);
        expect(isAllowedHtmlRenderFrameUrl('about:srcdoc')).toBe(true);
        expect(isAllowedHtmlRenderFrameUrl('about:srcdoc#section')).toBe(true);
        expect(isAllowedHtmlRenderFrameUrl('https://example.com')).toBe(false);
        expect(isAllowedHtmlRenderFrameUrl('file:///etc/passwd')).toBe(false);
    });

    it('maps offline, missing, and error states to expected ScreenState copy', () => {
        expect(resolveHtmlRenderStateCopy('offline')).toMatchObject({
            actionKey: 'sessions.banner.reconnectNow',
            kind: 'offline',
        });
        expect(resolveHtmlRenderStateCopy('missing')).toMatchObject({
            actionKey: undefined,
            kind: 'empty',
        });
        expect(resolveHtmlRenderStateCopy('error')).toMatchObject({
            actionKey: 'chat.htmlRender.retry',
            kind: 'error',
        });
    });
});
