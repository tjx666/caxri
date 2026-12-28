import { Buffer } from 'node:buffer';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MAX_PORTABLE_UNIX_SOCKET_PATH_BYTES } from '@caxri/system';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserOpenServer } from '../server';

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

    it('validates caller process ancestry against live Session roots', async () => {
        const directory = await makeTemporaryDirectory();
        const recorded: Array<Record<string, unknown>> = [];
        const writes: Array<{ level: string; event: string; payload: unknown }> = [];
        const knownSessions = new Set(['session-1', 'session-2', 'session-idle']);
        const owners = new Map([
            [50, { sessionId: 'session-1', provider: 'codex' }],
            [60, { sessionId: 'session-2', provider: 'claude' }],
        ]);
        const table = new Map([
            [50, { parentPid: 1, processId: 50, command: 'codex' }],
            [51, { parentPid: 50, processId: 51, command: 'cli' }],
            [60, { parentPid: 1, processId: 60, command: 'claude' }],
            [10385, { parentPid: 1, processId: 10385, command: 'router-app' }],
        ]);
        const server = new BrowserOpenServer({
            hasSession: (id) => knownSessions.has(id),
            logger: {
                write: (level: string, event: string, payload?: unknown) =>
                    writes.push({ level, event, payload }),
            } as never,
            owners: () => owners,
            sampleProcessTable: () => Promise.resolve(table as never),
            socketPath: join(directory, 'browser-open.sock'),
            token: 'secret-token',
            tracker: {
                record: (entry) => recorded.push(entry as unknown as Record<string, unknown>),
            },
            userDataPath: directory,
        });
        await server.start();
        try {
            // Live detached LaunchServices GUI app carrying a leaked valid sessionId must be rejected.
            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-1',
                    provider: 'antigravity',
                    url: 'https://private.example.com/page',
                    command: 'router-app',
                    cwd: '/Users/me/demo',
                    pid: '10385',
                    parentPid: '1',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(writes).toHaveLength(1));
            expect(recorded).toHaveLength(0);
            expect(writes[0]).toMatchObject({
                event: 'terminal.browser_auth_shown',
                payload: {
                    fields: {
                        attributed: false,
                        hasUserCode: false,
                        kind: 'open',
                        provider: null,
                        reason: 'unownedProcess',
                    },
                },
            });

            // Short-lived wrapper spawned by an unowned launchd app must also be rejected.
            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-1',
                    url: 'https://private.example.com/wrapped',
                    command: 'sh',
                    cwd: '/Users/me/demo',
                    pid: '90200',
                    parentPid: '10385',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(writes).toHaveLength(2));
            expect(recorded).toHaveLength(0);
            expect(writes[1]).toMatchObject({
                payload: { fields: { attributed: false, reason: 'unownedProcess' } },
            });

            // Short-lived wrapper whose live parent belongs to session-1 attributes with tracked pid 0.
            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-1',
                    url: 'https://docs.example.com/from-wrapper',
                    command: 'helper-cli',
                    cwd: '/Users/me/demo',
                    pid: '90100',
                    parentPid: '50',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(recorded).toHaveLength(1));
            expect(recorded[0]).toMatchObject({
                sessionId: 'session-1',
                provider: 'codex',
                kind: 'open',
                host: 'docs.example.com',
                pid: 0,
            });

            // Double-short-lived caller (both pid and parentPid exited) requires a live Session owner and non-launchd parent.
            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-1',
                    provider: 'antigravity',
                    url: 'https://docs.example.com/short-lived',
                    pid: '90300',
                    parentPid: '90299',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(recorded).toHaveLength(2));
            expect(recorded[1]).toMatchObject({
                sessionId: 'session-1',
                provider: 'antigravity',
                pid: 0,
            });

            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-idle',
                    url: 'https://docs.example.com/no-owner',
                    pid: '90301',
                    parentPid: '90298',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(writes).toHaveLength(3));
            expect(recorded).toHaveLength(2);
            expect(writes[2]).toMatchObject({
                payload: { fields: { attributed: false, reason: 'unownedProcess' } },
            });

            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-1',
                    url: 'https://docs.example.com/launchd-exited',
                    pid: '90302',
                    parentPid: '1',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(writes).toHaveLength(4));
            expect(recorded).toHaveLength(2);
            expect(writes[3]).toMatchObject({
                payload: { fields: { attributed: false, reason: 'unownedProcess' } },
            });

            // Live caller owned by session-1 carrying stale session-2 claims attributes to true owner session-1.
            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-2',
                    provider: 'claude',
                    url: 'https://docs.example.com/mismatch',
                    pid: '51',
                    parentPid: '50',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(recorded).toHaveLength(3));
            expect(recorded[2]).toMatchObject({
                sessionId: 'session-1',
                provider: 'codex',
                pid: 51,
            });

            const serializedLogs = JSON.stringify(writes);
            expect(serializedLogs).not.toContain('private.example.com');
            expect(serializedLogs).not.toContain('router-app');
        } finally {
            await server.close();
        }
    });

    it('falls back to claimedSessionId when process-table sampling fails transiently for non-launchd callers', async () => {
        const directory = await makeTemporaryDirectory();
        const recorded: Array<Record<string, unknown>> = [];
        const writes: Array<{ level: string; event: string; payload: unknown }> = [];
        const server = new BrowserOpenServer({
            hasSession: (id) => id === 'session-1',
            logger: {
                write: (level: string, event: string, payload?: unknown) =>
                    writes.push({ level, event, payload }),
            } as never,
            owners: () => new Map([[50, { sessionId: 'session-1', provider: 'codex' }]]),
            sampleProcessTable: () => Promise.reject(new Error('ps failed')),
            socketPath: join(directory, 'browser-open.sock'),
            token: 'secret-token',
            tracker: {
                record: (entry) => recorded.push(entry as unknown as Record<string, unknown>),
            },
            userDataPath: directory,
        });
        await server.start();
        try {
            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-1',
                    provider: 'claude',
                    url: 'https://docs.example.com/transient',
                    pid: '51',
                    parentPid: '50',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(recorded).toHaveLength(1));
            expect(recorded[0]).toMatchObject({
                sessionId: 'session-1',
                provider: 'claude',
                pid: 51,
            });

            expect(
                await postOpen(server.socketPath, 'secret-token', {
                    sessionId: 'session-1',
                    provider: 'claude',
                    url: 'https://docs.example.com/launchd-transient',
                    pid: '10385',
                    parentPid: '1',
                }),
            ).toBe(204);
            await vi.waitFor(() => expect(writes).toHaveLength(1));
            expect(recorded).toHaveLength(1);
            expect(writes[0]).toMatchObject({
                payload: { fields: { attributed: false, reason: 'unownedProcess' } },
            });
        } finally {
            await server.close();
        }
    });
});
