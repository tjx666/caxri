import {
    HTML_RENDER_DEFAULT_HEIGHT,
    HTML_RENDER_MESSAGE_CHANNEL,
    HTML_RENDER_MESSAGE_VERSION,
    HTML_RENDER_MIN_HEIGHT,
} from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import {
    clampMobileInlineHtmlRenderHeight,
    createHtmlRenderInlinePool,
    createMobileHtmlRenderHeightCache,
    MOBILE_HTML_RENDER_MAX_INLINE_HEIGHT,
    MOBILE_HTML_RENDER_MAX_INLINE_SLOTS,
    parseMobileHtmlRenderBridgeHeight,
} from '../inline-pool';

describe('clampMobileInlineHtmlRenderHeight', () => {
    it('clamps undefined, non-finite, too-small, and too-tall values into the mobile inline range', () => {
        expect(clampMobileInlineHtmlRenderHeight(undefined)).toBe(
            Math.min(MOBILE_HTML_RENDER_MAX_INLINE_HEIGHT, HTML_RENDER_DEFAULT_HEIGHT),
        );
        expect(clampMobileInlineHtmlRenderHeight(NaN)).toBe(
            Math.min(MOBILE_HTML_RENDER_MAX_INLINE_HEIGHT, HTML_RENDER_DEFAULT_HEIGHT),
        );
        expect(clampMobileInlineHtmlRenderHeight(12)).toBe(HTML_RENDER_MIN_HEIGHT);
        expect(clampMobileInlineHtmlRenderHeight(249.6)).toBe(250);
        expect(clampMobileInlineHtmlRenderHeight(980)).toBe(MOBILE_HTML_RENDER_MAX_INLINE_HEIGHT);
    });
});

describe('parseMobileHtmlRenderBridgeHeight', () => {
    it('returns height for valid messages matching expectedInstanceId and ignores everything else', () => {
        const valid = JSON.stringify({
            channel: HTML_RENDER_MESSAGE_CHANNEL,
            version: HTML_RENDER_MESSAGE_VERSION,
            instanceId: 'inst-1',
            type: 'height',
            height: 512.4,
        });
        expect(parseMobileHtmlRenderBridgeHeight(valid, 'inst-1')).toBe(512);
        expect(parseMobileHtmlRenderBridgeHeight(valid, 'inst-2')).toBeUndefined();

        const ready = JSON.stringify({
            channel: HTML_RENDER_MESSAGE_CHANNEL,
            version: HTML_RENDER_MESSAGE_VERSION,
            instanceId: 'inst-1',
            type: 'ready',
        });
        expect(parseMobileHtmlRenderBridgeHeight(ready, 'inst-1')).toBeUndefined();
        expect(parseMobileHtmlRenderBridgeHeight('{bad json', 'inst-1')).toBeUndefined();
        expect(
            parseMobileHtmlRenderBridgeHeight(
                JSON.stringify({
                    channel: HTML_RENDER_MESSAGE_CHANNEL,
                    version: HTML_RENDER_MESSAGE_VERSION,
                    instanceId: 'inst-1',
                    type: 'height',
                    height: -10,
                }),
                'inst-1',
            ),
        ).toBeUndefined();
    });
});

describe('createHtmlRenderInlinePool', () => {
    it('bounds active inline WebViews with LRU eviction and supports release and clear', () => {
        expect(MOBILE_HTML_RENDER_MAX_INLINE_SLOTS).toBe(2);
        const pool = createHtmlRenderInlinePool(2);
        const listener = vi.fn();
        const unsubscribe = pool.subscribe(listener);

        pool.claim('card-1');
        pool.claim('card-2');
        expect(pool.size()).toBe(2);
        expect(pool.isActive('card-1')).toBe(true);
        expect(pool.isActive('card-2')).toBe(true);
        expect(listener).toHaveBeenCalledTimes(2);

        // Re-claiming an active card refreshes recency without spurious subscriber redraws.
        pool.claim('card-1');
        expect(listener).toHaveBeenCalledTimes(2);

        // Claiming a third card evicts the least recently claimed (`card-2`).
        pool.claim('card-3');
        expect(pool.isActive('card-1')).toBe(true);
        expect(pool.isActive('card-2')).toBe(false);
        expect(pool.isActive('card-3')).toBe(true);
        expect(pool.size()).toBe(2);
        expect(listener).toHaveBeenCalledTimes(3);

        pool.release('missing');
        expect(listener).toHaveBeenCalledTimes(3);
        pool.release('card-1');
        expect(pool.isActive('card-1')).toBe(false);
        expect(pool.size()).toBe(1);
        expect(listener).toHaveBeenCalledTimes(4);

        pool.clear();
        expect(pool.size()).toBe(0);
        expect(listener).toHaveBeenCalledTimes(5);
        pool.clear();
        expect(listener).toHaveBeenCalledTimes(5);

        unsubscribe();
        pool.claim('card-4');
        expect(listener).toHaveBeenCalledTimes(5);
    });
});

describe('createMobileHtmlRenderHeightCache', () => {
    it('caches measured inline heights with LRU eviction and clear', () => {
        const cache = createMobileHtmlRenderHeightCache(2);
        cache.set('a', { height: 220, isScrollable: false });
        cache.set('b', { height: 400, isScrollable: true });
        expect(cache.get('a')).toEqual({ height: 220, isScrollable: false });

        cache.set('c', { height: 300, isScrollable: false });
        expect(cache.get('b')).toBeUndefined();
        expect(cache.get('a')).toEqual({ height: 220, isScrollable: false });
        expect(cache.get('c')).toEqual({ height: 300, isScrollable: false });

        cache.clear();
        expect(cache.get('a')).toBeUndefined();
    });
});
