import { beforeEach, describe, expect, it } from 'vitest';

import {
    clearHtmlRenderHeightCacheForTesting,
    getCachedHtmlRenderHeight,
    htmlRenderHeightKey,
    quantizeHtmlRenderWidth,
    setCachedHtmlRenderHeight,
} from './html-render-heights';

beforeEach(() => {
    clearHtmlRenderHeightCacheForTesting();
});

describe('html-render-heights', () => {
    it('quantizes widths into 16px buckets with a 160px floor', () => {
        expect(quantizeHtmlRenderWidth(0)).toBe(160);
        expect(quantizeHtmlRenderWidth(100)).toBe(160);
        expect(quantizeHtmlRenderWidth(633)).toBe(640);
        expect(quantizeHtmlRenderWidth(647)).toBe(640);
        expect(quantizeHtmlRenderWidth(650)).toBe(656);
    });

    it('caches and evicts heights with LRU ordering past 256 entries', () => {
        const kept = htmlRenderHeightKey({
            environmentId: 'local',
            renderId: 'kept',
            quantizedWidth: 640,
            typographyKey: 't',
        });
        const dropped = htmlRenderHeightKey({
            environmentId: 'local',
            renderId: 'dropped',
            quantizedWidth: 640,
            typographyKey: 't',
        });
        setCachedHtmlRenderHeight(kept, 220);
        setCachedHtmlRenderHeight(dropped, 300);
        for (let index = 0; index < 255; index += 1) {
            expect(getCachedHtmlRenderHeight(kept)).toBe(220);
            setCachedHtmlRenderHeight(
                htmlRenderHeightKey({
                    environmentId: 'local',
                    renderId: `r-${index}`,
                    quantizedWidth: 640,
                    typographyKey: 't',
                }),
                180,
            );
        }
        expect(getCachedHtmlRenderHeight(kept)).toBe(220);
        expect(getCachedHtmlRenderHeight(dropped)).toBeUndefined();
    });
});
