import type { Stats } from 'node:fs';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { cwd } from 'node:process';

import {
    CaxriError,
    HTML_RENDER_MAX_INLINE_HEIGHT,
    HTML_RENDER_MIN_HEIGHT,
    isHtmlDocumentStart,
    MAX_HTML_RENDER_BYTES,
    MAX_HTML_RENDER_TITLE_LENGTH,
} from '@caxri/protocol';

import type { RemoteCommandDefinition } from '../types';
import { inlineLocalHtmlImages } from './image-inliner';

function parseHeight(raw: string): number {
    if (!/^\d+$/u.test(raw)) {
        throw new CaxriError(
            'VALIDATION',
            `--height must be an integer between ${HTML_RENDER_MIN_HEIGHT} and ${HTML_RENDER_MAX_INLINE_HEIGHT}`,
        );
    }
    const value = Number(raw);
    if (value < HTML_RENDER_MIN_HEIGHT || value > HTML_RENDER_MAX_INLINE_HEIGHT) {
        throw new CaxriError(
            'VALIDATION',
            `--height must be an integer between ${HTML_RENDER_MIN_HEIGHT} and ${HTML_RENDER_MAX_INLINE_HEIGHT}`,
        );
    }
    return value;
}

/**
 * Parses `caxri html render <file.html> --title <title> [--height <px>]`, reads the standalone HTML document from disk
 * (including `/tmp` or scratch files), validates its document start, and inlines local image assets.
 */
export function parseHtmlRenderParameters(tokens: readonly string[], baseCwd = cwd()) {
    let filePath: string | undefined;
    let title: string | undefined;
    let height: number | undefined;

    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        if (token === '--title') {
            if (title !== undefined || index + 1 >= tokens.length) {
                throw new CaxriError('VALIDATION', '--title requires one value');
            }
            title = tokens[index + 1].trim();
            index += 1;
        } else if (token === '--height') {
            if (height !== undefined || index + 1 >= tokens.length) {
                throw new CaxriError('VALIDATION', '--height requires one value');
            }
            height = parseHeight(tokens[index + 1]);
            index += 1;
        } else if (token.startsWith('-')) {
            throw new CaxriError('VALIDATION', `Unexpected option: ${token.split('=', 1)[0]}`);
        } else if (filePath === undefined) {
            filePath = token;
        } else {
            throw new CaxriError('VALIDATION', `Unexpected argument: ${token}`);
        }
    }

    if (!filePath) {
        throw new CaxriError(
            'VALIDATION',
            'html render requires <file.html> --title <title> [--height <px>]',
        );
    }
    if (!title || title.length > MAX_HTML_RENDER_TITLE_LENGTH) {
        throw new CaxriError(
            'VALIDATION',
            `--title must be 1-${MAX_HTML_RENDER_TITLE_LENGTH} characters`,
        );
    }

    const resolvedPath = resolve(baseCwd, filePath);
    let stat: Stats;
    try {
        // oxlint-disable-next-line node/no-sync -- CLI argument parsing runs synchronously once before connecting.
        stat = statSync(resolvedPath);
    } catch {
        throw new CaxriError('VALIDATION', `HTML file not found: ${resolvedPath}`);
    }
    if (!stat.isFile()) {
        throw new CaxriError('VALIDATION', `HTML path is not a file: ${resolvedPath}`);
    }
    if (stat.size === 0 || stat.size > MAX_HTML_RENDER_BYTES) {
        throw new CaxriError(
            'VALIDATION',
            `HTML file must be between 1 and ${MAX_HTML_RENDER_BYTES} bytes`,
        );
    }

    // oxlint-disable-next-line node/no-sync -- CLI argument parsing reads one size-checked HTML file before connecting.
    const rawHtml = readFileSync(resolvedPath, 'utf8');
    if (!isHtmlDocumentStart(rawHtml)) {
        throw new CaxriError(
            'VALIDATION',
            'File must start with an HTML document declaration or root tag',
        );
    }
    const { html } = inlineLocalHtmlImages(rawHtml, resolvedPath);

    return {
        html,
        title,
        ...(height !== undefined && { height }),
        sourcePath: resolvedPath,
    };
}

/**
 * Publishes standalone HTML visual cards into the calling Agent Chat turn.
 */
export const HTML_COMMANDS: RemoteCommandDefinition[] = [
    {
        kind: 'remote',
        path: ['html', 'render'],
        method: 'agent.htmlRender.create',
        summary: 'Render a standalone HTML card inline in the current Agent Chat turn.',
        usage: '<file.html> --title <title> [--height <px>]',
        parseParams: (tokens) => parseHtmlRenderParameters(tokens),
        quietIdKey: 'renderId',
        requiresAgentEndpoint: true,
    },
];
