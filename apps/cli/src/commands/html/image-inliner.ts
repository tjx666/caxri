import type { Buffer } from 'node:buffer';
import { readFileSync, statSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    CaxriError,
    htmlRenderContentBytes,
    MAX_HTML_RENDER_BYTES,
    MAX_HTML_RENDER_IMAGE_BYTES,
    MAX_HTML_RENDER_IMAGES,
    MAX_HTML_RENDER_TOTAL_IMAGE_READ_BYTES,
} from '@caxri/protocol';

const IMG_TAG_PATTERN = /<img\b[^>]*>/giu;
const SRC_ATTRIBUTE_PATTERN = /(\bsrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/iu;

function sniffImageMime(bytes: Buffer, filePath: string): string | undefined {
    if (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
    ) {
        return 'image/png';
    }
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return 'image/jpeg';
    }
    if (bytes.length >= 6) {
        const header = bytes.subarray(0, 6).toString('ascii');
        if (header === 'GIF87a' || header === 'GIF89a') return 'image/gif';
    }
    if (
        bytes.length >= 12 &&
        bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
        bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
        return 'image/webp';
    }
    if (extname(filePath).toLowerCase() === '.svg') {
        const text = bytes
            .toString('utf8')
            .replace(/^\u{FEFF}/u, '')
            .replace(/^(?:\s|<!--[\s\S]*?-->|<\?xml[\s\S]*?\?>)*/iu, '');
        if (/^<svg[\s>]/iu.test(text)) return 'image/svg+xml';
    }
    return undefined;
}

function decodeHtmlAttribute(value: string): string {
    return value
        .replaceAll('&amp;', '&')
        .replaceAll('&quot;', '"')
        .replaceAll('&#39;', "'")
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>');
}

function resolveLocalImagePath(rawSource: string, baseDirectory: string): string | undefined {
    const trimmed = decodeHtmlAttribute(rawSource).trim();
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('data:')) return undefined;
    if (/^file:\/\//iu.test(trimmed)) {
        try {
            return fileURLToPath(trimmed);
        } catch {
            throw new CaxriError('VALIDATION', `Invalid file:// image URL: ${trimmed}`);
        }
    }
    if (/^[a-z][a-z\d+.-]*:/iu.test(trimmed) || trimmed.startsWith('//')) {
        // Remote or non-file URLs are never fetched by the CLI; the offline sandbox blocks them.
        return undefined;
    }
    const withoutFragment = trimmed.split(/[?#]/u, 1)[0];
    if (!withoutFragment) return undefined;
    return resolve(baseDirectory, decodeURIComponent(withoutFragment));
}

/**
 * Inlines local `<img src>` assets (relative paths and `file://` URLs) into self-contained `data:` URIs with strict
 * magic-byte and size limits. Never fetches remote URLs.
 */
export function inlineLocalHtmlImages(
    html: string,
    htmlFilePath: string,
): { html: string; inlinedCount: number } {
    const baseDirectory = dirname(resolve(htmlFilePath));
    const cache = new Map<string, string>();
    let uniqueCount = 0;
    let totalBytesRead = 0;
    let inlinedCount = 0;

    const rewritten = html.replaceAll(IMG_TAG_PATTERN, (tag) => {
        const match = SRC_ATTRIBUTE_PATTERN.exec(tag);
        if (!match) return tag;
        const rawSource = [match[2], match[3], match[4]].find(Boolean) ?? '';
        const localPath = resolveLocalImagePath(rawSource, baseDirectory);
        if (!localPath) return tag;

        let dataUri = cache.get(localPath);
        if (!dataUri) {
            uniqueCount += 1;
            if (uniqueCount > MAX_HTML_RENDER_IMAGES) {
                throw new CaxriError(
                    'VALIDATION',
                    `HTML card references more than ${MAX_HTML_RENDER_IMAGES} local images`,
                );
            }
            let size: number;
            try {
                // oxlint-disable-next-line node/no-sync -- CLI inlining runs synchronously on size-capped local images.
                const stat = statSync(localPath);
                if (!stat.isFile()) {
                    throw new CaxriError('VALIDATION', `Local image is not a file: ${localPath}`);
                }
                size = stat.size;
            } catch (error) {
                if (error instanceof CaxriError) throw error;
                throw new CaxriError('VALIDATION', `Local image not found: ${localPath}`);
            }
            if (size > MAX_HTML_RENDER_IMAGE_BYTES) {
                throw new CaxriError(
                    'VALIDATION',
                    `Local image exceeds ${MAX_HTML_RENDER_IMAGE_BYTES} bytes: ${localPath}`,
                );
            }
            totalBytesRead += size;
            if (totalBytesRead > MAX_HTML_RENDER_TOTAL_IMAGE_READ_BYTES) {
                throw new CaxriError(
                    'VALIDATION',
                    `Combined local images exceed ${MAX_HTML_RENDER_TOTAL_IMAGE_READ_BYTES} bytes`,
                );
            }
            // oxlint-disable-next-line node/no-sync -- CLI inlining reads size-capped local images before uploading.
            const bytes = readFileSync(localPath);
            const mime = sniffImageMime(bytes, localPath);
            if (!mime) {
                throw new CaxriError(
                    'VALIDATION',
                    `Unsupported or invalid local image format: ${localPath}`,
                );
            }
            dataUri = `data:${mime};base64,${bytes.toString('base64')}`;
            cache.set(localPath, dataUri);
        }

        inlinedCount += 1;
        const prefix = match[1];
        return tag.replace(match[0], () => `${prefix}"${dataUri}"`);
    });

    if (htmlRenderContentBytes(rewritten) > MAX_HTML_RENDER_BYTES) {
        throw new CaxriError(
            'VALIDATION',
            `HTML document exceeds ${MAX_HTML_RENDER_BYTES} bytes after inlining local images`,
        );
    }
    return { html: rewritten, inlinedCount };
}
