import { Buffer } from 'node:buffer';
import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MAX_PORTABLE_UNIX_SOCKET_PATH_BYTES } from '@caxri/system';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserOpenServer } from '../server';
import { applyBrowserOpenEnvironment, prependPathEntry, writeBrowserOpenShim } from '../shim';

const temporaryDirectories: string[] = [];

async function makeTemporaryDirectory(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-browser-auth-'));
    await chmod(directory, 0o700);
    temporaryDirectories.push(directory);
    return directory;
}

function postOpen(
    socketPath: string,
    token: string,
    fields: Record<string, string>,
): Promise<number> {
    const body = new URLSearchParams(fields).toString();
    return new Promise((resolve, reject) => {
        const request = httpRequest(
            {
                socketPath,
                path: '/open',
                method: 'POST',
                headers: {
                    'content-type': 'application/x-www-form-urlencoded',
                    'content-length': Buffer.byteLength(body),
                    'x-caxri-token': token,
                },
            },
            (response) => {
                response.resume();
                response.on('end', () => resolve(response.statusCode ?? 0));
            },
        );
        request.on('error', reject);
        request.end(body);
    });
}

afterEach(async () => {
    const directories = [...temporaryDirectories];
    temporaryDirectories.length = 0;
    await Promise.all(
        directories.map((directory) => rm(directory, { recursive: true, force: true })),
    );
});

describe('browser-open shim helpers', () => {
    it('prepends shims directory idempotently and keeps explicit BROWSER', () => {
        expect(prependPathEntry('/usr/bin:/bin:/tmp/shims', '/tmp/shims')).toBe(
            '/tmp/shims:/usr/bin:/bin',
        );
        const context = {
            shimsDir: '/tmp/shims',
            openPath: '/tmp/shims/open',
            socketPath: '/tmp/run/browser-open.sock',
            token: 'abc',
            sessionId: 's1',
            terminalId: 't1',
            provider: 'claude',
        };
        const withDefaultBrowser = applyBrowserOpenEnvironment({ PATH: '/usr/bin' }, context);
        expect(withDefaultBrowser.BROWSER).toBe('/tmp/shims/open');
        expect(withDefaultBrowser.PATH).toBe('/tmp/shims:/usr/bin');

        const withCustomBrowser = applyBrowserOpenEnvironment(
            { PATH: '/usr/bin', BROWSER: '/custom/browser' },
            context,
        );
        expect(withCustomBrowser.BROWSER).toBe('/custom/browser');
    });

    it('writes an executable open shim without stray backslash escapes', async () => {
        const directory = await makeTemporaryDirectory();
        const paths = await writeBrowserOpenShim({ userDataPath: directory });
        const fileStat = await stat(paths.openPath);
        expect(fileStat.mode & 0o111).toBe(0o111);
        const script = await readFile(paths.openPath, 'utf8');
        expect(script).toContain('exec /usr/bin/open "$@"');
        expect(script).toContain('${CAXRI_BROWSER_OPEN_SOCKET-}');
        expect(script).not.toContain(String.raw`\${CAXRI_BROWSER_OPEN_SOCKET-}`);
        expect(script).toContain('--config -');
    });
});

describe('BrowserOpenServer', () => {
    it('keeps the default socket path within the portable AF_UNIX limit even for deep profile paths', () => {
        const deepProfile = join(tmpdir(), 'a'.repeat(60), 'b'.repeat(60), 'profile');
        const server = new BrowserOpenServer({
            hasSession: () => false,
            logger: { write: vi.fn() } as never,
            owners: () => new Map(),
            tracker: { record: vi.fn() },
            userDataPath: deepProfile,
        });
        expect(Buffer.byteLength(server.socketPath, 'utf8')).toBeLessThanOrEqual(
            MAX_PORTABLE_UNIX_SOCKET_PATH_BYTES,
        );
    });

    it('rejects bad tokens, ignores loopback previews, attributes valid and fallback requests', async () => {
        const directory = await makeTemporaryDirectory();
        const recorded: unknown[] = [];
        const writes: unknown[] = [];
        const server = new BrowserOpenServer({
            hasSession: (id) => id === 'session-1',
            logger: { write: (...arguments_: unknown[]) => writes.push(arguments_) } as never,
            owners: () => new Map([[50, { sessionId: 'session-1', provider: 'codex' }]]),
            sampleProcessTable: () =>
                Promise.resolve(
                    new Map([
                        [51, { parentPid: 50, processId: 51, command: 'cli' }],
                        [50, { parentPid: 1, processId: 50, command: 'codex' }],
                    ]) as never,
                ),
            socketPath: join(directory, 'browser-open.sock'),
            token: 'secret-token',
            tracker: { record: (entry) => recorded.push(entry) },
            userDataPath: directory,
        });
        await server.start();
        try {
            expect(
                await postOpen(server.socketPath, 'wrong-token', {
                    url: 'https://auth.example.com/oauth/device?user_code=ABCD-1234',
                }),
            ).toBe(403);
            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-1',
                    url: 'http://localhost:3000/preview',
                }),
            ).toBe(204);
            expect(recorded).toHaveLength(0);

            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-1',
                    provider: 'claude',
                    url: 'https://auth.example.com/cdn-cgi/access/oauth/device?user_code=ABCD-1234',
                    command: 'cloudflared access login',
                    cwd: '/Users/me/demo',
                    pid: '51',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(recorded).toHaveLength(1));
            expect(recorded[0]).toEqual({
                sessionId: 'session-1',
                kind: 'login',
                host: 'auth.example.com',
                userCode: 'ABCD-1234',
                command: 'cloudflared access login',
                cwd: '/Users/me/demo',
                provider: 'claude',
                pid: 51,
            });

            // Fallback PID walk when env var is missing.
            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    url: 'https://admin.example.com/approval/1',
                    command: 'helper-cli',
                    cwd: '/tmp',
                    pid: '51',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(recorded).toHaveLength(2));
            expect(recorded[1]).toMatchObject({
                sessionId: 'session-1',
                kind: 'approval',
                host: 'admin.example.com',
                provider: 'codex',
                pid: 51,
            });

            // When a Session root process invokes `open` directly, report pid 0 so the marker does not stay alive
            // for the whole Session lifetime.
            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-1',
                    url: 'https://docs.example.com/guide',
                    command: 'codex',
                    cwd: '/tmp',
                    pid: '50',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(recorded).toHaveLength(3));
            expect(recorded[2]).toMatchObject({
                sessionId: 'session-1',
                kind: 'open',
                host: 'docs.example.com',
                pid: 0,
            });
            expect(JSON.stringify(writes)).not.toContain('auth.example.com');
            expect(JSON.stringify(writes)).not.toContain('ABCD-1234');
        } finally {
            await server.close();
        }
    });
});
