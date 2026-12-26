import { describe, expect, it } from 'vitest';

import {
    clampHtmlRenderFitHeight,
    clampHtmlRenderHeight,
    createHtmlRenderHeightFollower,
    extractHtmlRenderIdsFromText,
    findViewportHeightUnit,
    isHtmlDocumentStart,
    validateHtmlRenderDocument,
} from '../validation.js';

describe('html render validation', () => {
    it('accepts doctype and html root starts after BOM, whitespace, and comments', () => {
        expect(isHtmlDocumentStart('\u{FEFF}  <!-- note -->\n<!DOCTYPE html><html></html>')).toBe(
            true,
        );
        expect(isHtmlDocumentStart('<html lang="en"><body>ok</body></html>')).toBe(true);
        expect(isHtmlDocumentStart('<div>fragment</div>')).toBe(false);
        expect(isHtmlDocumentStart('# markdown')).toBe(false);
        expect(isHtmlDocumentStart('<!-- unclosed')).toBe(false);
    });

    it('detects viewport height units in style tags and inline style attributes only', () => {
        expect(
            findViewportHeightUnit('<!doctype html><style>body { min-height: 100vh; }</style>'),
        ).toBe('100vh');
        expect(findViewportHeightUnit('<!doctype html><div style="height: 50dvh">hi</div>')).toBe(
            '50dvh',
        );
        expect(
            findViewportHeightUnit('<!doctype html><style>.x { max-height: 80vmax; }</style>'),
        ).toBe('80vmax');
        expect(
            findViewportHeightUnit(
                '<!doctype html><style>/* 100vh */ .x::after { content: "100vh"; }</style><p>Use 100vh carefully</p><pre><code>height: 100vh</code></pre><script>const note = "100vh";</script>',
            ),
        ).toBeUndefined();
    });

    it('validates complete documents with clear error reasons', () => {
        expect(validateHtmlRenderDocument(' '.repeat(3))).toMatchObject({
            ok: false,
            reason: 'empty',
        });
        expect(validateHtmlRenderDocument('<div>nope</div>')).toMatchObject({
            ok: false,
            reason: 'not_html_document',
        });
        expect(
            validateHtmlRenderDocument('<!doctype html><style>body{height:100vh}</style>'),
        ).toMatchObject({
            ok: false,
            reason: 'viewport_height_unit',
        });
        expect(
            validateHtmlRenderDocument('<!doctype html><html><body><p>ok</p></body></html>'),
        ).toEqual({
            ok: true,
            byteSize: 50,
        });
    });

    it('clamps inline and fit heights and extracts unique render ids in order', () => {
        expect(clampHtmlRenderHeight(undefined)).toBe(360);
        expect(clampHtmlRenderHeight(10)).toBe(80);
        expect(clampHtmlRenderHeight(9_999)).toBe(1_200);
        expect(clampHtmlRenderFitHeight(9_999)).toBe(4_000);
        expect(
            extractHtmlRenderIdsFromText(
                'first htmlr-0123456789abcdef01234567 repeat htmlr-0123456789abcdef01234567 second htmlr-fedcba9876543210fedcba98 invalid htmlr-123',
            ),
        ).toEqual(['htmlr-0123456789abcdef01234567', 'htmlr-fedcba9876543210fedcba98']);
    });

    it('holds height after oscillating directions four times inside one second', () => {
        const follow = createHtmlRenderHeightFollower();
        expect(follow(200, 0)).toBe(200);
        expect(follow(320, 100)).toBe(320);
        expect(follow(210, 200)).toBe(210);
        expect(follow(330, 300)).toBe(330);
        expect(follow(220, 400)).toBe(220);
        expect(follow(340, 500)).toBe(340);
        expect(follow(150, 600)).toBe(340);
    });
});
