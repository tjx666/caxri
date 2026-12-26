import {
    HTML_RENDER_DEFAULT_HEIGHT,
    HTML_RENDER_ID_SCAN_PATTERN,
    HTML_RENDER_MAX_FIT_HEIGHT,
    HTML_RENDER_MAX_INLINE_HEIGHT,
    HTML_RENDER_MIN_HEIGHT,
    MAX_HTML_RENDER_BYTES,
} from './contract.js';

const utf8Encoder = new TextEncoder();

type HtmlRenderValidationErrorReason =
    'empty' | 'too_large' | 'not_html_document' | 'viewport_height_unit';

export type HtmlRenderValidationResult =
    | { ok: true; byteSize: number }
    | { ok: false; reason: HtmlRenderValidationErrorReason; detail: string };

const VIEWPORT_HEIGHT_UNITS = new Set([
    'vh',
    'svh',
    'lvh',
    'dvh',
    'vb',
    'svb',
    'lvb',
    'dvb',
    'vmax',
]);

function isIdentifierChar(code: number): boolean {
    return (
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        code === 45 ||
        code === 95
    );
}

function isDigit(code: number): boolean {
    return code >= 48 && code <= 57;
}

const ASCII_WHITESPACE_CODES = new Set([32, 9, 10, 13, 12]);

function isWhitespace(code: number): boolean {
    return ASCII_WHITESPACE_CODES.has(code);
}

function skipQuotedString(css: string, startIndex: number): number {
    const quote = css[startIndex];
    let index = startIndex + 1;
    while (index < css.length) {
        if (css[index] === '\\') {
            index += 2;
            continue;
        }
        if (css[index] === quote) return index + 1;
        index += 1;
    }
    return index;
}

/**
 * Skips an optional UTF-8 BOM, leading ASCII whitespace, and HTML comments, then checks whether the document begins
 * with `<!doctype html` or `<html`.
 */
export function isHtmlDocumentStart(html: string): boolean {
    let index = html.startsWith('\u{FEFF}') ? 1 : 0;
    while (index < html.length) {
        while (index < html.length && isWhitespace(html.codePointAt(index) ?? 0)) index += 1;
        if (html.startsWith('<!--', index)) {
            const closeIndex = html.indexOf('-->', index + 4);
            if (closeIndex === -1) return false;
            index = closeIndex + 3;
            continue;
        }
        break;
    }
    const tail = html.slice(index);
    return /^(?:<!doctype\s+html\b|<html(?:\s|>|$))/iu.test(tail);
}

/**
 * Linear CSS scanner that skips comments and quoted strings, returning the first numeric viewport-height unit such as
 * `100vh` or `50dvh`. It intentionally avoids backtracking regular expressions on large inline stylesheets.
 */
function scanCssForViewportHeightUnit(css: string): string | undefined {
    let index = 0;
    while (index < css.length) {
        const ch = css[index];
        const next = css[index + 1];
        if (ch === '/' && next === '*') {
            const closeIndex = css.indexOf('*/', index + 2);
            if (closeIndex === -1) return undefined;
            index = closeIndex + 2;
            continue;
        }
        if (ch === '"' || ch === "'") {
            index = skipQuotedString(css, index);
            continue;
        }
        const code = css.codePointAt(index) ?? 0;
        const isStartsNumber =
            isDigit(code) ||
            (ch === '.' && index + 1 < css.length && isDigit(css.codePointAt(index + 1) ?? 0));
        if (isStartsNumber) {
            const previousCode = index > 0 ? (css.codePointAt(index - 1) ?? 0) : 0;
            if (previousCode === 0 || !isIdentifierChar(previousCode)) {
                const start = index;
                while (index < css.length && isDigit(css.codePointAt(index) ?? 0)) index += 1;
                if (css[index] === '.' && isDigit(css.codePointAt(index + 1) ?? 0)) {
                    index += 1;
                    while (index < css.length && isDigit(css.codePointAt(index) ?? 0)) index += 1;
                }
                const unitStart = index;
                while (index < css.length && isIdentifierChar(css.codePointAt(index) ?? 0))
                    index += 1;
                const unit = css.slice(unitStart, index).toLowerCase();
                if (VIEWPORT_HEIGHT_UNITS.has(unit)) return css.slice(start, index);
                continue;
            }
        }
        index += 1;
    }
    return undefined;
}

/**
 * Finds the end index of a tag starting at `start` (pointing at `<`), respecting quoted attribute values.
 */
function findTagEnd(html: string, start: number): number {
    let index = start + 1;
    while (index < html.length) {
        const ch = html[index];
        if (ch === '"' || ch === "'") {
            const quote = ch;
            index += 1;
            while (index < html.length && html[index] !== quote) index += 1;
            index += 1;
            continue;
        }
        if (ch === '>') return index;
        index += 1;
    }
    return -1;
}

/**
 * Scans inline `style="..."` / `style='...'` attributes in one opening tag for viewport-height units.
 */
function scanTagInlineStyle(tag: string): string | undefined {
    let index = 1;
    while (index < tag.length && !isWhitespace(tag.codePointAt(index) ?? 0) && tag[index] !== '>')
        index += 1;
    while (index < tag.length) {
        while (index < tag.length && isWhitespace(tag.codePointAt(index) ?? 0)) index += 1;
        if (index >= tag.length || tag[index] === '>' || tag[index] === '/') break;
        const nameStart = index;
        while (
            index < tag.length &&
            tag[index] !== '=' &&
            tag[index] !== '>' &&
            tag[index] !== '/' &&
            !isWhitespace(tag.codePointAt(index) ?? 0)
        )
            index += 1;
        const name = tag.slice(nameStart, index).toLowerCase();
        while (index < tag.length && isWhitespace(tag.codePointAt(index) ?? 0)) index += 1;
        if (tag[index] !== '=') continue;
        index += 1;
        while (index < tag.length && isWhitespace(tag.codePointAt(index) ?? 0)) index += 1;
        let value: string;
        if (tag[index] === '"' || tag[index] === "'") {
            const quote = tag[index];
            const valueStart = index + 1;
            const valueEnd = tag.indexOf(quote, valueStart);
            if (valueEnd === -1) break;
            value = tag.slice(valueStart, valueEnd);
            index = valueEnd + 1;
        } else {
            const valueStart = index;
            while (
                index < tag.length &&
                !isWhitespace(tag.codePointAt(index) ?? 0) &&
                tag[index] !== '>'
            )
                index += 1;
            value = tag.slice(valueStart, index);
        }
        if (name === 'style') {
            const found = scanCssForViewportHeightUnit(value);
            if (found) return found;
        }
    }
    return undefined;
}

/**
 * Checks CSS contexts only (`<style>` bodies and inline `style` attributes) for viewport-height units (`vh`, `svh`,
 * `lvh`, `dvh`, `vb`, `svb`, `lvb`, `dvb`, `vmax`), so prose, code examples, and scripts mentioning `100vh` pass.
 */
export function findViewportHeightUnit(html: string): string | undefined {
    let index = 0;
    while (index < html.length) {
        const lt = html.indexOf('<', index);
        if (lt === -1) return undefined;
        if (html.startsWith('<!--', lt)) {
            const closeIndex = html.indexOf('-->', lt + 4);
            if (closeIndex === -1) return undefined;
            index = closeIndex + 3;
            continue;
        }
        const tagEnd = findTagEnd(html, lt);
        if (tagEnd === -1) return undefined;
        const tag = html.slice(lt, tagEnd + 1);
        const nameMatch = /^<([a-z][\w-]*)/iu.exec(tag);
        if (!nameMatch) {
            index = tagEnd + 1;
            continue;
        }
        const tagName = nameMatch[1].toLowerCase();
        const inlineMatch = scanTagInlineStyle(tag);
        if (inlineMatch) return inlineMatch;
        if (tagName === 'style' && !tag.endsWith('/>')) {
            const closeTag = html.slice(tagEnd + 1).search(/<\/style\s*>/iu);
            if (closeTag === -1) return scanCssForViewportHeightUnit(html.slice(tagEnd + 1));
            const cssEnd = tagEnd + 1 + closeTag;
            const cssMatch = scanCssForViewportHeightUnit(html.slice(tagEnd + 1, cssEnd));
            if (cssMatch) return cssMatch;
            const closeEnd = html.indexOf('>', cssEnd);
            index = closeEnd === -1 ? html.length : closeEnd + 1;
            continue;
        }
        if (tagName === 'script' && !tag.endsWith('/>')) {
            const closeTag = html.slice(tagEnd + 1).search(/<\/script\s*>/iu);
            if (closeTag === -1) return undefined;
            const closeEnd = html.indexOf('>', tagEnd + 1 + closeTag);
            index = closeEnd === -1 ? html.length : closeEnd + 1;
            continue;
        }
        index = tagEnd + 1;
    }
    return undefined;
}

export function htmlRenderContentBytes(html: string): number {
    return utf8Encoder.encode(html).length;
}

export function clampHtmlRenderHeight(value: number | undefined): number {
    if (value === undefined || !Number.isFinite(value)) return HTML_RENDER_DEFAULT_HEIGHT;
    return Math.min(
        HTML_RENDER_MAX_INLINE_HEIGHT,
        Math.max(HTML_RENDER_MIN_HEIGHT, Math.round(value)),
    );
}

export function clampHtmlRenderFitHeight(value: number): number {
    if (!Number.isFinite(value)) return HTML_RENDER_DEFAULT_HEIGHT;
    return Math.min(
        HTML_RENDER_MAX_FIT_HEIGHT,
        Math.max(HTML_RENDER_MIN_HEIGHT, Math.round(value)),
    );
}

/**
 * Guards inline frames against self-sizing feedback loops: if reported height flips direction at least 4 times inside
 * one second, the follower holds the taller of the last two heights until width or typography resets it.
 */
export function createHtmlRenderHeightFollower(): (reported: number, now: number) => number {
    let previous: number | undefined;
    let direction = 0;
    let flips: number[] = [];
    let held: number | undefined;
    return (reported: number, now: number): number => {
        if (held !== undefined) return held;
        const height = clampHtmlRenderFitHeight(reported);
        const next = previous === undefined ? 0 : Math.sign(height - previous);
        if (next !== 0 && next === -direction) {
            flips = [...flips.filter((at) => now - at < 1000), now];
            if (flips.length >= 4) held = Math.max(height, previous ?? height);
        }
        if (next !== 0) direction = next;
        previous = height;
        return held ?? height;
    };
}

export function extractHtmlRenderIdsFromText(text: string): string[] {
    const found = new Set<string>();
    for (const match of text.matchAll(HTML_RENDER_ID_SCAN_PATTERN)) {
        found.add(match[0]);
    }
    return [...found];
}

export function validateHtmlRenderDocument(html: string): HtmlRenderValidationResult {
    if (html.trim().length === 0) {
        return { ok: false, reason: 'empty', detail: 'HTML document is empty' };
    }
    const byteSize = htmlRenderContentBytes(html);
    if (byteSize > MAX_HTML_RENDER_BYTES) {
        return {
            ok: false,
            reason: 'too_large',
            detail: `HTML document is ${byteSize} bytes; maximum is ${MAX_HTML_RENDER_BYTES} bytes`,
        };
    }
    if (!isHtmlDocumentStart(html)) {
        return {
            ok: false,
            reason: 'not_html_document',
            detail: 'HTML file must start with <!doctype html> or <html>',
        };
    }
    const viewportUnit = findViewportHeightUnit(html);
    if (viewportUnit) {
        return {
            ok: false,
            reason: 'viewport_height_unit',
            detail: `Viewport height unit "${viewportUnit}" is not allowed in inline HTML cards; use auto-height layout or fixed pixels instead`,
        };
    }
    return { ok: true, byteSize };
}
