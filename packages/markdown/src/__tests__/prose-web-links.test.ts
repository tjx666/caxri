import { describe, expect, it } from 'vitest';

import { proseWebLinks, webLinkTarget } from '../prose-web-links';

describe('proseWebLinks', () => {
    it('finds http(s) URLs with their offsets', () => {
        expect(
            proseWebLinks('see https://lobehub.com 流量怎么样, or https://a.dev/x?y=1.'),
        ).toEqual([
            { index: 4, text: 'https://lobehub.com', url: 'https://lobehub.com' },
            { index: 34, text: 'https://a.dev/x?y=1', url: 'https://a.dev/x?y=1' },
        ]);
    });

    it('finds URLs wrapped in backticks without swallowing the closing backtick', () => {
        expect(proseWebLinks('打开 `https://example.com/a`')).toEqual([
            { index: 4, text: 'https://example.com/a', url: 'https://example.com/a' },
        ]);
        expect(proseWebLinks('`curl https://example.com/a`')).toEqual([
            { index: 6, text: 'https://example.com/a', url: 'https://example.com/a' },
        ]);
    });

    it('leaves bare domains, emails, and file paths as text', () => {
        expect(proseWebLinks('example.com me@example.com src/app.ts:12')).toEqual([]);
    });
});

describe('webLinkTarget', () => {
    it.each([
        ['https://example.com/channel/directory', 'https://example.com/channel/directory'],
        ['  https://example.com/a  ', 'https://example.com/a'],
        ['http://localhost:3000/api?x=1#top', 'http://localhost:3000/api?x=1#top'],
        ['http://127.0.0.1:8080', 'http://127.0.0.1:8080'],
        ['http://[::1]:3000/debug', 'http://[::1]:3000/debug'],
        ['https://example.com/中文?q=1', 'https://example.com/中文?q=1'],
        ['https://example.com/a_(1)', 'https://example.com/a_(1)'],
        ['HTTPS://EXAMPLE.COM/foo', 'HTTPS://EXAMPLE.COM/foo'],
    ])('accepts %s', (value, expected) => {
        expect(webLinkTarget(value)).toBe(expected);
    });

    it.each([
        '',
        ' '.repeat(3),
        'curl https://example.com',
        'https://a.com https://b.com',
        'example.com/a',
        'mailto:a@example.com',
        'file:///tmp/a.txt',
        'javascript:alert(1)',
        'ws://localhost:3000',
        'redis://localhost:6379',
        'https://user:pass@example.com',
        'https://user@example.com',
        'https://*.example.com',
        'https://<host>/api',
        'https://example.com.',
        'https://example.com)',
        'https://',
        `https://example.com/${'a'.repeat(16_385)}`,
    ])('rejects %s', (value) => {
        expect(webLinkTarget(value)).toBeUndefined();
    });
});
