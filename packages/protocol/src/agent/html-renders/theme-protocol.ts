import { z } from 'zod';

import { clampHtmlRenderFitHeight } from './validation.js';

/**
 * Single public CSS custom-property namespace injected into inline HTML cards. Authors pair each variable with a
 * fallback so raw `.html` files stay readable when opened directly in a browser.
 */
export const HTML_RENDER_THEME_VARIABLES = [
    '--caxri-background',
    '--caxri-surface',
    '--caxri-elevated',
    '--caxri-foreground',
    '--caxri-muted',
    '--caxri-border',
    '--caxri-accent',
    '--caxri-accent-foreground',
    '--caxri-success',
    '--caxri-warning',
    '--caxri-danger',
    '--caxri-chart',
    '--caxri-font-sans',
    '--caxri-font-mono',
] as const;

const safeCssValueSchema = z
    .string()
    .min(1)
    .max(256)
    .refine(
        (value) => !/[;{}<>\n\r]/u.test(value),
        'Theme CSS value must not contain delimiters or newlines',
    );

const htmlRenderThemePayloadSchema = z.strictObject({
    mode: z.enum(['light', 'dark']),
    tokens: z.partialRecord(z.enum(HTML_RENDER_THEME_VARIABLES), safeCssValueSchema),
    typographyScale: z.number().min(0.5).max(2.5).optional(),
});

export type HtmlRenderThemePayload = z.infer<typeof htmlRenderThemePayloadSchema>;

/**
 * Strict offline CSP enforced by Desktop response headers and Mobile outer document meta tags.
 */
export const HTML_RENDER_CSP =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'";

const HTML_RENDER_THEME_FRAGMENT_PREFIX = 'caxri-theme=';
export const HTML_RENDER_MESSAGE_CHANNEL = 'caxri-html-render';
export const HTML_RENDER_MESSAGE_VERSION = 1;

export type HtmlRenderParentMessage =
    | {
          channel: typeof HTML_RENDER_MESSAGE_CHANNEL;
          version: typeof HTML_RENDER_MESSAGE_VERSION;
          instanceId: string;
          type: 'theme';
          theme: HtmlRenderThemePayload;
      }
    | {
          channel: typeof HTML_RENDER_MESSAGE_CHANNEL;
          version: typeof HTML_RENDER_MESSAGE_VERSION;
          instanceId: string;
          type: 'measure';
      };

export type HtmlRenderChildMessage =
    { type: 'ready' } | { type: 'height'; height: number } | { type: 'escape' };

const childBaseSchema = z.strictObject({
    channel: z.literal(HTML_RENDER_MESSAGE_CHANNEL),
    version: z.literal(HTML_RENDER_MESSAGE_VERSION),
    instanceId: z.string().min(1).max(200),
});

const childMessageSchema = z.discriminatedUnion('type', [
    childBaseSchema.extend({ type: z.literal('ready') }),
    childBaseSchema.extend({
        type: z.literal('height'),
        height: z.number().positive().max(100_000),
    }),
    childBaseSchema.extend({ type: z.literal('escape') }),
]);

function bytesToBase64Url(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) binary += String.fromCodePoint(byte);
    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll(/=+$/gu, '');
}

function base64UrlToBytes(input: string): Uint8Array | undefined {
    try {
        const normalized = input.replaceAll('-', '+').replaceAll('_', '/');
        const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
        const binary = atob(`${normalized}${padding}`);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.codePointAt(index) ?? 0;
        }
        return bytes;
    } catch {
        return undefined;
    }
}

export function encodeHtmlRenderThemeFragment(payload: HtmlRenderThemePayload): string {
    const validated = htmlRenderThemePayloadSchema.parse(payload);
    const bytes = new TextEncoder().encode(JSON.stringify(validated));
    return `#${HTML_RENDER_THEME_FRAGMENT_PREFIX}${bytesToBase64Url(bytes)}`;
}

export function decodeHtmlRenderThemeFragment(hash: string): HtmlRenderThemePayload | undefined {
    const trimmed = hash.startsWith('#') ? hash.slice(1) : hash;
    if (!trimmed.startsWith(HTML_RENDER_THEME_FRAGMENT_PREFIX)) return undefined;
    const encoded = trimmed.slice(HTML_RENDER_THEME_FRAGMENT_PREFIX.length);
    const bytes = base64UrlToBytes(encoded);
    if (!bytes) return undefined;
    try {
        const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
        const validated = htmlRenderThemePayloadSchema.safeParse(parsed);
        return validated.success ? validated.data : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Validates a `postMessage` payload from a sandboxed HTML render iframe. Callers must still verify `event.source ===
 * iframe.contentWindow` before invoking this helper because opaque sandbox origins are always `"null"`.
 */
export function parseHtmlRenderChildMessage(
    data: unknown,
    expectedInstanceId: string,
): HtmlRenderChildMessage | undefined {
    const parsed = childMessageSchema.safeParse(data);
    if (!parsed.success || parsed.data.instanceId !== expectedInstanceId) return undefined;
    if (parsed.data.type === 'height') {
        return { type: 'height', height: clampHtmlRenderFitHeight(parsed.data.height) };
    }
    return { type: parsed.data.type };
}

function escapeInlineJson(value: unknown): string {
    return JSON.stringify(value)
        .replaceAll('<', String.raw`\u003c`)
        .replaceAll('>', String.raw`\u003e`)
        .replaceAll('\u{2028}', String.raw`\u2028`)
        .replaceAll('\u{2029}', String.raw`\u2029`);
}

function escapeHtmlAttribute(value: string): string {
    return value
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}

export interface HtmlRenderBootstrapOptions {
    instanceId: string;
    initialTheme?: HtmlRenderThemePayload;
    includeCspMeta?: boolean;
}

function buildHtmlRenderBootstrapAssets(options: HtmlRenderBootstrapOptions): {
    cspMeta: string;
    baseStyle: string;
    script: string;
} {
    const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttribute(HTML_RENDER_CSP)}">`;
    const baseStyle = `<style data-caxri-html-render-base>@layer caxri-base{*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0;background:var(--caxri-background,transparent);color:var(--caxri-foreground,inherit);font-family:var(--caxri-font-sans,system-ui,-apple-system,sans-serif)}img,svg,canvas{max-width:100%}}</style>`;
    const config = {
        channel: HTML_RENDER_MESSAGE_CHANNEL,
        version: HTML_RENDER_MESSAGE_VERSION,
        instanceId: options.instanceId,
        prefix: HTML_RENDER_THEME_FRAGMENT_PREFIX,
        allowedTokens: HTML_RENDER_THEME_VARIABLES,
        initialTheme: options.initialTheme ?? null,
    };
    const scriptBody = String.raw`(()=>{const c=${escapeInlineJson(config)};const allowed=new Set(c.allowedTokens);function post(msg){try{parent.postMessage({channel:c.channel,version:c.version,instanceId:c.instanceId,...msg},'*');}catch{}}function applyTheme(t){if(!t||typeof t!=='object')return;const r=document.documentElement;if(t.mode==='dark'||t.mode==='light'){r.dataset.caxriTheme=t.mode;r.style.colorScheme=t.mode;}const tokens=t.tokens;if(tokens&&typeof tokens==='object'){for(const k of Object.keys(tokens)){const v=tokens[k];if(allowed.has(k)&&typeof v==='string'&&!/[;{}<>\n\r]/.test(v)){r.style.setProperty(k,v);}}}}function readHash(){try{const h=location.hash.startsWith('#')?location.hash.slice(1):location.hash;if(!h.startsWith(c.prefix))return null;let b=h.slice(c.prefix.length).replace(/-/g,'+').replace(/_/g,'/');while(b.length%4!==0)b+='=';const bin=atob(b);const arr=new Uint8Array(bin.length);for(let i=0;i<bin.length;i+=1)arr[i]=bin.charCodeAt(i);return JSON.parse(new TextDecoder().decode(arr));}catch{return null;}}applyTheme(readHash()||c.initialTheme);post({type:'ready'});let lastH=0;let raf=0;function measure(){raf=0;const b=document.body;if(!b)return;const rect=b.getBoundingClientRect();const cs=getComputedStyle(b);const mt=parseFloat(cs.marginTop)||0;const mb=parseFloat(cs.marginBottom)||0;const h=Math.ceil(Math.max(rect.height+mt+mb,b.scrollHeight));if(h>0&&Math.abs(h-lastH)>=2){lastH=h;post({type:'height',height:h});}}function schedule(){if(!raf)raf=requestAnimationFrame(measure);}function start(){schedule();if(typeof ResizeObserver==='function'&&document.body){const ro=new ResizeObserver(schedule);ro.observe(document.body);}}window.addEventListener('message',(e)=>{if(e.source!==parent)return;const d=e.data;if(!d||d.channel!==c.channel||d.version!==c.version||d.instanceId!==c.instanceId)return;if(d.type==='theme'){applyTheme(d.theme);schedule();}else if(d.type==='measure'){lastH=0;schedule();}});window.addEventListener('keydown',(e)=>{if(e.key!=='Escape'||e.defaultPrevented||e.metaKey||e.ctrlKey||e.altKey||e.shiftKey)return;const t=e.target;if(t&&typeof t==='object'&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/i.test(t.tagName||'')))return;post({type:'escape'});});if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();window.addEventListener('load',()=>{lastH=0;schedule();});})();`;
    return {
        cspMeta,
        baseStyle,
        script: `<script data-caxri-html-render-bootstrap>${scriptBody}</script>`,
    };
}

/**
 * Injects trusted Caxri CSP meta (optional), base layer style, and bootstrap script before author scripts while keeping
 * `<!doctype html>` at byte zero so standards mode is preserved.
 */
export function injectHtmlRenderBootstrap(
    html: string,
    options: HtmlRenderBootstrapOptions,
): string {
    const assets = buildHtmlRenderBootstrapAssets(options);
    const injection = `${options.includeCspMeta ? assets.cspMeta : ''}${assets.baseStyle}${assets.script}`;
    const headMatch = /<head(?:\s[^>]*)?>/iu.exec(html);
    if (headMatch) {
        const at = headMatch.index + headMatch[0].length;
        return `${html.slice(0, at)}${injection}${html.slice(at)}`;
    }
    const htmlMatch = /<html(?:\s[^>]*)?>/iu.exec(html);
    if (htmlMatch) {
        const at = htmlMatch.index + htmlMatch[0].length;
        return `${html.slice(0, at)}<head>${injection}</head>${html.slice(at)}`;
    }
    const doctypeMatch = /^\s*(?:<!--[\s\S]*?-->\s*)*<!doctype\s+html[^>]*>/iu.exec(html);
    if (doctypeMatch) {
        const at = doctypeMatch.index + doctypeMatch[0].length;
        return `${html.slice(0, at)}<head>${injection}</head>${html.slice(at)}`;
    }
    return `<!doctype html><html><head>${injection}</head><body>${html}</body></html>`;
}

/**
 * Wraps an HTML snapshot inside a trusted outer document for Mobile WebView viewing, enforcing the offline CSP on both
 * the outer document and the sandboxed inner `srcdoc` iframe. When `reportHeight` is enabled for inline timeline cards,
 * only the trusted outer shell listens for validated height messages from the inner iframe and forwards them to
 * `window.ReactNativeWebView.postMessage`; the opaque sandboxed inner frame never gains native bridge access.
 */
export function buildMobileHtmlRenderOuterDocument(options: {
    title: string;
    html: string;
    instanceId: string;
    theme: HtmlRenderThemePayload;
    reportHeight?: boolean;
}): string {
    const inner = injectHtmlRenderBootstrap(options.html, {
        instanceId: options.instanceId,
        initialTheme: options.theme,
        includeCspMeta: true,
    });
    const bg =
        options.theme.tokens['--caxri-background'] ??
        (options.theme.mode === 'dark' ? '#111113' : '#ffffff');
    const safeBg = /[;{}<>\n\r]/u.test(bg) ? 'transparent' : bg;
    const outerCsp = escapeHtmlAttribute(HTML_RENDER_CSP);
    const safeTitle = escapeHtmlAttribute(options.title);
    const safeSrcdoc = escapeHtmlAttribute(inner);
    const viewportContent = options.reportHeight
        ? 'width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no'
        : 'width=device-width,initial-scale=1,maximum-scale=4';
    const bridgeScript = options.reportHeight
        ? `<script data-caxri-html-render-mobile-bridge>(()=>{const c=${escapeInlineJson({
              channel: HTML_RENDER_MESSAGE_CHANNEL,
              version: HTML_RENDER_MESSAGE_VERSION,
              instanceId: options.instanceId,
          })};window.addEventListener('message',(e)=>{const f=document.getElementById('caxri-html-frame');if(!f||e.source!==f.contentWindow)return;const d=e.data;if(!d||d.channel!==c.channel||d.version!==c.version||d.instanceId!==c.instanceId)return;if(d.type!=='height'||typeof d.height!=='number'||!Number.isFinite(d.height)||d.height<=0)return;try{const b=window.ReactNativeWebView;if(b&&typeof b.postMessage==='function'){b.postMessage(JSON.stringify({channel:c.channel,version:c.version,instanceId:c.instanceId,type:'height',height:d.height}));}}catch{}});})();</script>`
        : '';
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="${viewportContent}"><meta http-equiv="Content-Security-Policy" content="${outerCsp}"><title>${safeTitle}</title><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:${safeBg};color-scheme:${options.theme.mode}}iframe{border:0;width:100%;height:100%;display:block;background:transparent}</style>${bridgeScript}</head><body><iframe id="caxri-html-frame" title="${safeTitle}" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${safeSrcdoc}"></iframe></body></html>`;
}
