import { Buffer } from 'node:buffer';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { inlineLocalHtmlImages } from '../image-inliner';

const TINY_PNG = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const directories: string[] = [];
function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), 'caxri-cli-html-'));
    directories.push(directory);
    return directory;
}

afterEach(() => {
    while (directories.length > 0) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe('inlineLocalHtmlImages', () => {
    it('inlines valid local PNG and SVG images and leaves remote URLs untouched', () => {
        const directory = temporaryDirectory();
        mkdirSync(join(directory, 'assets'), { recursive: true });
        writeFileSync(join(directory, 'assets', 'dot.png'), TINY_PNG);
        writeFileSync(
            join(directory, 'assets', 'icon.svg'),
            '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>',
        );
        const htmlPath = join(directory, 'card.html');
        const html = [
            '<!doctype html><html><body>',
            '<img src="./assets/dot.png" alt="dot">',
            '<img src="assets/icon.svg" alt="icon">',
            '<img src="https://example.com/remote.png" alt="remote">',
            '</body></html>',
        ].join('');

        const result = inlineLocalHtmlImages(html, htmlPath);
        expect(result.inlinedCount).toBe(2);
        expect(result.html).toContain('data:image/png;base64,');
        expect(result.html).toContain('data:image/svg+xml;base64,');
        expect(result.html).toContain('https://example.com/remote.png');
    });

    it('rejects files whose magic bytes do not match an allowed image format', () => {
        const directory = temporaryDirectory();
        writeFileSync(join(directory, 'fake.png'), 'not a png file');
        expect(() =>
            inlineLocalHtmlImages(
                '<!doctype html><html><body><img src="./fake.png"></body></html>',
                join(directory, 'card.html'),
            ),
        ).toThrow(/Unsupported or invalid local image format/u);
    });
});
