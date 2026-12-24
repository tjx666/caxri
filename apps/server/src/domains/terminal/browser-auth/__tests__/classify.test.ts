import { describe, expect, it } from 'vitest';

import { classifyBrowserOpenUrl, redactDisplayCommand, shortenCwd } from '../classify';

describe('classifyBrowserOpenUrl', () => {
    it('classifies OAuth device flow URLs and extracts short user_code', () => {
        expect(
            classifyBrowserOpenUrl(
                'https://auth.example.com/cdn-cgi/access/oauth/device?user_code=ABCD-1234',
            ),
        ).toEqual({
            kind: 'login',
            host: 'auth.example.com',
            userCode: 'ABCD-1234',
        });
    });

    it('extracts short device code from code= but ignores long OAuth authorization codes', () => {
        expect(classifyBrowserOpenUrl('https://github.com/login/device?code=WXYZ-9876')).toEqual({
            kind: 'login',
            host: 'github.com',
            userCode: 'WXYZ-9876',
        });
        expect(
            classifyBrowserOpenUrl(
                'https://auth.example.com/oauth/callback?code=abcdefghijklmnopqrstuvwxyz0123456789',
            ),
        ).toEqual({
            kind: 'login',
            host: 'auth.example.com',
        });
    });

    it('classifies approval and passkey URLs as approval', () => {
        expect(classifyBrowserOpenUrl('https://admin.example.com/requests/approval/42')).toEqual({
            kind: 'approval',
            host: 'admin.example.com',
        });
        expect(classifyBrowserOpenUrl('https://admin.example.com/passkey-confirm?id=9')).toEqual({
            kind: 'approval',
            host: 'admin.example.com',
        });
    });

    it('classifies other non-loopback HTTP(S) URLs as open and strips credentials', () => {
        expect(classifyBrowserOpenUrl('https://user:pass@docs.example.com/guide')).toEqual({
            kind: 'open',
            host: 'docs.example.com',
        });
    });

    it('ignores plain loopback previews but reports loopback auth URLs', () => {
        expect(classifyBrowserOpenUrl('http://localhost:3000/dashboard')).toBeUndefined();
        expect(classifyBrowserOpenUrl('http://127.0.0.1:5173/')).toBeUndefined();
        expect(classifyBrowserOpenUrl('http://[::1]:8080/preview')).toBeUndefined();
        expect(classifyBrowserOpenUrl('https://app.localhost:4000/home')).toBeUndefined();
        expect(classifyBrowserOpenUrl('http://localhost:3000/oauth/login')).toEqual({
            kind: 'login',
            host: 'localhost:3000',
        });
    });

    it('rejects non-HTTP(S) schemes and malformed URLs', () => {
        expect(classifyBrowserOpenUrl('file:///etc/passwd')).toBeUndefined();
        expect(classifyBrowserOpenUrl('mailto:user@example.com')).toBeUndefined();
        expect(classifyBrowserOpenUrl('not a url')).toBeUndefined();
    });
});

describe('redactDisplayCommand and shortenCwd', () => {
    it('folds home directory, collapses whitespace, and redacts secret flags', () => {
        const command =
            'cloudflared   access --token secret-abc --api-key=key-xyz -H "Authorization: Bearer tok-123" /Users/me/project';
        const redacted = redactDisplayCommand(command, '/Users/me');
        expect(redacted).toContain('~/project');
        expect(redacted).not.toContain('secret-abc');
        expect(redacted).not.toContain('key-xyz');
        expect(redacted).not.toContain('tok-123');
        expect(redacted).toContain('--token [redacted]');
        expect(redacted).toContain('--api-key=[redacted]');
        expect(redacted).toContain('Bearer [redacted]');
    });

    it('folds cwd home prefix cleanly', () => {
        expect(shortenCwd('/Users/me/code/demo', '/Users/me')).toBe('~/code/demo');
        expect(shortenCwd('/Users/me', '/Users/me')).toBe('~');
        expect(shortenCwd('/Users/user/demo', '/Users/u')).toBe('/Users/user/demo');
    });
});
