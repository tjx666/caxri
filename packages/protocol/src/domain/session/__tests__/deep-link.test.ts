import { describe, expect, it } from 'vitest';

import { parseCaxriLink, sessionLink } from '../deep-link.js';

describe('caxri links', () => {
    it('round-trips a Session link', () => {
        const link = sessionLink('session-1');

        expect(link).toBe('caxri://open/session/session-1');
        expect(parseCaxriLink(link)).toEqual({
            ok: true,
            target: { kind: 'session', sessionId: 'session-1' },
        });
    });

    it('encodes and decodes characters that are not URL-safe', () => {
        expect(parseCaxriLink(sessionLink('a b/c'))).toEqual({
            ok: true,
            target: { kind: 'session', sessionId: 'a b/c' },
        });
    });

    it('tolerates a trailing slash', () => {
        expect(parseCaxriLink('caxri://open/session/session-1/')).toMatchObject({ ok: true });
    });

    it.each([
        ['not a URL', 'malformed'],
        ['https://open/session/session-1', 'malformed'],
        ['caxri://pair?addresses=192.0.2.1', 'unsupported'],
        ['caxri://session/session-1/file.ts', 'unsupported'],
        ['caxri://open/project/project-1', 'unsupported'],
        ['caxri://open/session', 'unsupported'],
        ['caxri://open/session/a/b', 'unsupported'],
        ['caxri://open/session/%E0%A4%A', 'invalidId'],
        [`caxri://open/session/${'x'.repeat(201)}`, 'invalidId'],
    ])('rejects %s as %s', (url, reason) => {
        expect(parseCaxriLink(url)).toEqual({ ok: false, reason });
    });
});
