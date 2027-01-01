import {
    HTML_RENDER_DEFAULT_HEIGHT,
    HTML_RENDER_MIN_HEIGHT,
    parseHtmlRenderChildMessage,
} from '@caxri/protocol';

import { notifyListeners } from '../../../lib/notify-listeners';
import { mobileHtmlRenderCache, mobileHtmlRenderFetcher } from './agent-chat-html-render-loader';

/**
 * Maximum number of HTML visual cards that may keep an active inline WebView mounted in the scrolling timeline at once,
 * bounding native WebView memory and keeping FlashList scrolling smooth. Older cards stay lightweight tap-to-preview
 * placeholders while keeping their fullscreen button one tap away.
 */
export const MOBILE_HTML_RENDER_MAX_INLINE_SLOTS = 2;

/**
 * Maximum height in logical pixels for an inline HTML visual card inside the phone timeline. Cards taller than this cap
 * allow scrolling inside the frame or one-tap fullscreen viewing.
 */
export const MOBILE_HTML_RENDER_MAX_INLINE_HEIGHT = 400;

export function clampMobileInlineHtmlRenderHeight(value: number | undefined): number {
    if (value === undefined || !Number.isFinite(value)) {
        return Math.min(MOBILE_HTML_RENDER_MAX_INLINE_HEIGHT, HTML_RENDER_DEFAULT_HEIGHT);
    }
    return Math.min(
        MOBILE_HTML_RENDER_MAX_INLINE_HEIGHT,
        Math.max(HTML_RENDER_MIN_HEIGHT, Math.round(value)),
    );
}

/**
 * Parses a raw `WebView.onMessage` payload forwarded by the trusted mobile outer shell, returning the reported content
 * height (before inline clamping, so callers can detect overflow) when the message matches `expectedInstanceId`.
 */
export function parseMobileHtmlRenderBridgeHeight(
    rawData: string,
    expectedInstanceId: string,
): number | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawData);
    } catch {
        return undefined;
    }
    const message = parseHtmlRenderChildMessage(parsed, expectedInstanceId);
    return message?.type === 'height' ? message.height : undefined;
}

export interface HtmlRenderInlinePool {
    claim(key: string): void;
    clear(): void;
    isActive(key: string): boolean;
    release(key: string): void;
    size(): number;
    subscribe(listener: () => void): () => void;
}

/**
 * Bounded LRU pool tracking which inline HTML visual cards are allowed to mount a native `<WebView>` simultaneously.
 */
export function createHtmlRenderInlinePool(
    maxSlots = MOBILE_HTML_RENDER_MAX_INLINE_SLOTS,
): HtmlRenderInlinePool {
    const limit = Math.max(1, Math.trunc(maxSlots));
    const active = new Set<string>();
    const listeners = new Set<() => void>();

    const notify = (): void => {
        notifyListeners(listeners, undefined);
    };

    return {
        claim: (key) => {
            const wasActive = active.has(key);
            if (wasActive) {
                active.delete(key);
                active.add(key);
                return;
            }
            active.add(key);
            while (active.size > limit) {
                const oldest = active.values().next().value;
                if (oldest === undefined) break;
                active.delete(oldest);
            }
            notify();
        },
        release: (key) => {
            if (!active.delete(key)) return;
            notify();
        },
        clear: () => {
            if (active.size === 0) return;
            active.clear();
            notify();
        },
        isActive: (key) => active.has(key),
        size: () => active.size,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

export interface MobileHtmlRenderHeightCache {
    clear(): void;
    get(key: string): { height: number; isScrollable: boolean } | undefined;
    set(key: string, entry: { height: number; isScrollable: boolean }): void;
}

/**
 * Remembers the last measured inline height per card so FlashList recycling or re-activating an evicted card opens at
 * its settled height without a layout jump.
 */
export function createMobileHtmlRenderHeightCache(maxEntries = 64): MobileHtmlRenderHeightCache {
    const entries = new Map<string, { height: number; isScrollable: boolean }>();
    return {
        clear: () => entries.clear(),
        get: (key) => {
            const found = entries.get(key);
            if (!found) return;
            entries.delete(key);
            entries.set(key, found);
            return found;
        },
        set: (key, entry) => {
            if (entries.has(key)) entries.delete(key);
            else if (entries.size >= maxEntries) {
                const oldest = entries.keys().next().value;
                if (oldest !== undefined) entries.delete(oldest);
            }
            entries.set(key, entry);
        },
    };
}

export const mobileHtmlRenderInlinePool = createHtmlRenderInlinePool();
export const mobileHtmlRenderHeightCache = createMobileHtmlRenderHeightCache();

/**
 * Clears all mobile HTML visual card caches, in-flight chunk fetches, active inline slots, and remembered heights when
 * the paired Server scope changes.
 */
export function resetMobileHtmlRenderState(): void {
    mobileHtmlRenderCache.clear();
    mobileHtmlRenderFetcher.clear();
    mobileHtmlRenderInlinePool.clear();
    mobileHtmlRenderHeightCache.clear();
}
