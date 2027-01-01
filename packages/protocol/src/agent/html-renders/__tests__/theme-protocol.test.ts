import { describe, expect, it } from 'vitest';

import {
    buildMobileHtmlRenderOuterDocument,
    decodeHtmlRenderThemeFragment,
    encodeHtmlRenderThemeFragment,
    HTML_RENDER_CSP,
    HTML_RENDER_MESSAGE_CHANNEL,
    HTML_RENDER_MESSAGE_VERSION,
    injectHtmlRenderBootstrap,
    parseHtmlRenderChildMessage,
} from '../theme-protocol.js';

describe('html render theme protocol', () => {
    it('round-trips safe theme payloads via URL fragment and rejects malformed input', () => {
        const fragment = encodeHtmlRenderThemeFragment({
            mode: 'dark',
            tokens: {
                '--caxri-background': '#101014',
                '--caxri-foreground': '#f4f4f5',
                '--caxri-accent': '#60a5fa',
            },
            typographyScale: 1,
        });
        expect(fragment.startsWith('#caxri-theme=')).toBe(true);
        expect(decodeHtmlRenderThemeFragment(fragment)).toEqual({
            mode: 'dark',
            tokens: {
                '--caxri-background': '#101014',
                '--caxri-foreground': '#f4f4f5',
                '--caxri-accent': '#60a5fa',
            },
            typographyScale: 1,
        });
        expect(decodeHtmlRenderThemeFragment('#other=abc')).toBeUndefined();
        expect(decodeHtmlRenderThemeFragment('#caxri-theme=!!!')).toBeUndefined();
        expect(() =>
            encodeHtmlRenderThemeFragment({
                mode: 'light',
                tokens: { '--caxri-background': 'red; background:url(https://evil.example)' },
            }),
        ).toThrow();
    });

    it('validates ready, height, and escape child messages against expected instanceId', () => {
        expect(
            parseHtmlRenderChildMessage(
                {
                    channel: HTML_RENDER_MESSAGE_CHANNEL,
                    version: HTML_RENDER_MESSAGE_VERSION,
                    instanceId: 'inst-1',
                    type: 'ready',
                },
                'inst-1',
            ),
        ).toEqual({ type: 'ready' });
        expect(
            parseHtmlRenderChildMessage(
                {
                    channel: HTML_RENDER_MESSAGE_CHANNEL,
                    version: HTML_RENDER_MESSAGE_VERSION,
                    instanceId: 'inst-1',
                    type: 'escape',
                },
                'inst-1',
            ),
        ).toEqual({ type: 'escape' });
        expect(
            parseHtmlRenderChildMessage(
                {
                    channel: HTML_RENDER_MESSAGE_CHANNEL,
                    version: HTML_RENDER_MESSAGE_VERSION,
                    instanceId: 'inst-2',
                    type: 'escape',
                },
                'inst-1',
            ),
        ).toBeUndefined();
        expect(
            parseHtmlRenderChildMessage(
                {
                    channel: HTML_RENDER_MESSAGE_CHANNEL,
                    version: HTML_RENDER_MESSAGE_VERSION,
                    instanceId: 'inst-1',
                    type: 'height',
                    height: 412.4,
                },
                'inst-1',
            ),
        ).toEqual({ type: 'height', height: 412 });
        expect(
            parseHtmlRenderChildMessage(
                {
                    channel: HTML_RENDER_MESSAGE_CHANNEL,
                    version: HTML_RENDER_MESSAGE_VERSION,
                    instanceId: 'inst-2',
                    type: 'height',
                    height: 412,
                },
                'inst-1',
            ),
        ).toBeUndefined();
        expect(
            parseHtmlRenderChildMessage({ type: 'height', height: 200 }, 'inst-1'),
        ).toBeUndefined();
    });

    it('keeps doctype first when injecting bootstrap and wraps mobile docs with offline CSP', () => {
        const source =
            '<!doctype html><html><head><title>Report</title></head><body>ok</body></html>';
        const injected = injectHtmlRenderBootstrap(source, {
            instanceId: 'inst-1',
            includeCspMeta: false,
        });
        expect(injected.startsWith('<!doctype html>')).toBe(true);
        expect(injected).toContain('data-caxri-html-render-bootstrap');
        expect(injected).toContain("post({type:'ready'})");
        expect(injected).toContain("post({type:'escape'})");
        expect(injected).toContain('isContentEditable');
        expect(injected.indexOf('data-caxri-html-render-bootstrap')).toBeLessThan(
            injected.indexOf('<title>Report</title>'),
        );

        const mobileDocument = buildMobileHtmlRenderOuterDocument({
            title: 'KPI <Summary>',
            html: source,
            instanceId: 'inst-2',
            theme: { mode: 'light', tokens: { '--caxri-background': '#ffffff' } },
        });
        expect(mobileDocument).toContain('sandbox="allow-scripts"');
        expect(mobileDocument).toContain('referrerpolicy="no-referrer"');
        expect(mobileDocument).toContain(HTML_RENDER_CSP.replaceAll('"', '&quot;'));
        expect(mobileDocument).toContain('<title>KPI &lt;Summary&gt;</title>');
        expect(mobileDocument).not.toContain('allow-same-origin');
        expect(mobileDocument).not.toContain('data-caxri-html-render-mobile-bridge');
        expect(mobileDocument).toContain('maximum-scale=4');

        const inlineMobileDocument = buildMobileHtmlRenderOuterDocument({
            title: 'Inline KPI',
            html: source,
            instanceId: 'inst-3',
            theme: { mode: 'dark', tokens: { '--caxri-background': '#101014' } },
            reportHeight: true,
        });
        expect(inlineMobileDocument).toContain('data-caxri-html-render-mobile-bridge');
        expect(inlineMobileDocument).toContain('id="caxri-html-frame"');
        expect(inlineMobileDocument).toContain('maximum-scale=1,user-scalable=no');
        expect(inlineMobileDocument).toContain('sandbox="allow-scripts"');
        expect(inlineMobileDocument).not.toContain('allow-same-origin');
        expect(inlineMobileDocument.indexOf('data-caxri-html-render-mobile-bridge')).toBeLessThan(
            inlineMobileDocument.indexOf('<iframe '),
        );
    });
});
