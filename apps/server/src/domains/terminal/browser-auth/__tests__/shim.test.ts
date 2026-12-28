import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyBrowserOpenEnvironment, prependPathEntry, writeBrowserOpenShim } from '../shim';

const execFileAsync = promisify(execFile);

const SCRUBBED_CAXRI_VARIABLES = [
    'CAXRI_BROWSER_OPEN_SHIMS_DIR',
    'CAXRI_BROWSER_OPEN_SOCKET',
    'CAXRI_BROWSER_OPEN_TOKEN',
    'CAXRI_BROWSER_OPEN_SESSION_ID',
    'CAXRI_BROWSER_OPEN_TERMINAL_ID',
    'CAXRI_BROWSER_OPEN_PROVIDER',
    'CAXRI_MANAGED_AGENT',
    'CAXRI_AGENT_ENDPOINT_HOST_ID',
    'CAXRI_AGENT_ENDPOINT_ID',
    'CAXRI_AGENT_ENDPOINT_GENERATION',
    'CAXRI_AGENT_ENDPOINT_TOKEN',
    'CAXRI_CLI',
    'CAXRI_CLI_PATH',
    'CAXRI_USER_DATA_DIR',
    'CAXRI_HOOK_LAUNCH_ID',
    'CAXRI_HOOK_RECEIPTS',
    'CAXRI_HOOK_RUNTIME',
    'CAXRI_HOOK_SOCKET',
    'CAXRI_HOOK_TERMINAL_ID',
    'CAXRI_HOOK_TOKEN',
    'CAXRI_HOOK_DIGEST',
    'CAXRI_HOOK_SCHEMA_CLAUDE',
    'CAXRI_HOOK_SCHEMA_CODEX',
    'CAXRI_HOOK_SCHEMA_GROK',
    'CAXRI_HOOK_SCHEMA_ANTIGRAVITY',
    'CAXRI_SHELL_INTEGRATION_DIR',
    'CAXRI_USER_ZDOTDIR',
    'CAXRI_AGENT_LAUNCHER_RUNTIME',
    'CAXRI_AGENT_LAUNCHER_ENTRY',
    'CAXRI_AGENT_LAUNCHER_SOCKET',
    'CAXRI_AGENT_LAUNCHER_ID',
    'CAXRI_AGENT_LAUNCHER_TOKEN',
] as const;

const temporaryDirectories: string[] = [];

async function makeTemporaryDirectory(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-browser-auth-shim-'));
    await chmod(directory, 0o700);
    temporaryDirectories.push(directory);
    return directory;
}

function shellSingleQuote(value: string): string {
    return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

async function createFakeOpenExecutable(
    directory: string,
): Promise<{ executablePath: string; captureFile: string }> {
    const executablePath = join(directory, 'fake open');
    const captureFile = join(directory, 'capture.json');
    const script = `#!/bin/sh
exec ${shellSingleQuote(process.execPath)} -e 'const fs = require("node:fs"); fs.writeFileSync(process.argv[1], JSON.stringify({ argv: process.argv.slice(2), env: process.env }));' ${shellSingleQuote(captureFile)} "$@"
`;
    await writeFile(executablePath, script, { mode: 0o755 });
    await chmod(executablePath, 0o755);
    return { executablePath, captureFile };
}

function buildLeakedCaxriEnvironment(shimsDirectory: string): Record<string, string> {
    const environment: Record<string, string> = {};
    for (const key of SCRUBBED_CAXRI_VARIABLES) environment[key] = `value-${key}`;
    environment.CAXRI_BROWSER_OPEN_SHIMS_DIR = shimsDirectory;
    return environment;
}

async function startCaptureSocketServer(socketPath: string): Promise<{
    requests: URLSearchParams[];
    close: () => Promise<void>;
}> {
    const requests: URLSearchParams[] = [];
    const server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
            requests.push(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
            response.writeHead(204).end();
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, () => resolve());
    });
    await chmod(socketPath, 0o600);
    return {
        requests,
        close: () =>
            new Promise<void>((resolve) => {
                server.close(() => resolve());
            }),
    };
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

describe.skipIf(process.platform !== 'darwin')('open shim runtime isolation', () => {
    it('scrubs shim PATH, BROWSER, ZDOTDIR, and session CAXRI_* variables on HTTP(S) opens while posting parentPid', async () => {
        const directory = await makeTemporaryDirectory();
        const userDataPath = join(directory, 'Application Support', 'Caxri');
        const socketPath = join(directory, 'open.sock');
        const fakeOpen = await createFakeOpenExecutable(directory);
        const paths = await writeBrowserOpenShim({
            userDataPath,
            openExecutable: fakeOpen.executablePath,
        });
        const captureServer = await startCaptureSocketServer(socketPath);
        try {
            const environment: NodeJS.ProcessEnv = {
                ...buildLeakedCaxriEnvironment(paths.shimsDir),
                PATH: `${paths.shimsDir}:/tmp/dir with spaces/bin:/usr/bin:/bin`,
                BROWSER: paths.openPath,
                ZDOTDIR: '/tmp/caxri-shell-integration',
                CAXRI_SHELL_INTEGRATION_DIR: '/tmp/caxri-shell-integration',
                CAXRI_USER_ZDOTDIR: '/Users/me',
                CAXRI_BROWSER_OPEN_SOCKET: socketPath,
                CAXRI_BROWSER_OPEN_TOKEN: 'shim-token',
                CAXRI_BROWSER_OPEN_SESSION_ID: 'session-1',
                CAXRI_BROWSER_OPEN_TERMINAL_ID: 'terminal-1',
                CAXRI_BROWSER_OPEN_PROVIDER: 'codex',
                UNRELATED_MARKER: 'keep-me',
            };
            await execFileAsync(
                paths.openPath,
                ['https://docs.example.com/guide?q=hello world', 'second arg'],
                { cwd: directory, env: environment },
            );
            const captured = JSON.parse(await readFile(fakeOpen.captureFile, 'utf8')) as {
                argv: string[];
                env: Record<string, string>;
            };
            expect(captured.argv).toEqual([
                'https://docs.example.com/guide?q=hello world',
                'second arg',
            ]);
            expect(captured.env.PATH).toBe('/tmp/dir with spaces/bin:/usr/bin:/bin');
            expect(captured.env.BROWSER).toBeUndefined();
            expect(captured.env.ZDOTDIR).toBe('/Users/me');
            expect(captured.env.UNRELATED_MARKER).toBe('keep-me');
            for (const key of SCRUBBED_CAXRI_VARIABLES) expect(captured.env[key]).toBeUndefined();

            await vi.waitFor(() => expect(captureServer.requests).toHaveLength(1));
            const posted = captureServer.requests[0];
            expect(posted.get('url')).toBe('https://docs.example.com/guide?q=hello world');
            expect(posted.get('sessionId')).toBe('session-1');
            expect(posted.get('terminalId')).toBe('terminal-1');
            expect(posted.get('provider')).toBe('codex');
            expect(Number(posted.get('pid'))).toBeGreaterThan(1);
            expect(Number(posted.get('parentPid'))).toBeGreaterThan(0);
            expect(posted.get('command')?.length).toBeGreaterThan(0);
            expect(posted.get('cwd')?.length).toBeGreaterThan(0);
        } finally {
            await captureServer.close();
        }
    });

    it.each([[['-a', 'FakeApp', '/tmp/doc.pdf']], [['-R', 'https://docs.example.com/reveal']]])(
        'scrubs injected environment on %j without posting while keeping custom BROWSER',
        async (arguments_) => {
            const directory = await makeTemporaryDirectory();
            const userDataPath = join(directory, 'Application Support', 'Caxri');
            const socketPath = join(directory, 'open.sock');
            const fakeOpen = await createFakeOpenExecutable(directory);
            const paths = await writeBrowserOpenShim({
                userDataPath,
                openExecutable: fakeOpen.executablePath,
            });
            const captureServer = await startCaptureSocketServer(socketPath);
            try {
                const environment: NodeJS.ProcessEnv = {
                    ...buildLeakedCaxriEnvironment(paths.shimsDir),
                    PATH: `${paths.shimsDir}:/usr/bin:/bin`,
                    BROWSER: '/Users/me/custom-browser',
                    ZDOTDIR: '/tmp/caxri-shell-integration',
                    CAXRI_SHELL_INTEGRATION_DIR: '/tmp/caxri-shell-integration',
                    CAXRI_USER_ZDOTDIR: '',
                    CAXRI_BROWSER_OPEN_SOCKET: socketPath,
                    CAXRI_BROWSER_OPEN_TOKEN: 'shim-token',
                };
                await execFileAsync(paths.openPath, arguments_, {
                    cwd: directory,
                    env: environment,
                });
                const captured = JSON.parse(await readFile(fakeOpen.captureFile, 'utf8')) as {
                    argv: string[];
                    env: Record<string, string>;
                };
                expect(captured.argv).toEqual(arguments_);
                expect(captured.env.PATH).toBe('/usr/bin:/bin');
                expect(captured.env.BROWSER).toBe('/Users/me/custom-browser');
                expect(captured.env.ZDOTDIR).toBeUndefined();
                for (const key of SCRUBBED_CAXRI_VARIABLES)
                    expect(captured.env[key]).toBeUndefined();
                expect(captureServer.requests).toHaveLength(0);
            } finally {
                await captureServer.close();
            }
        },
    );
});
