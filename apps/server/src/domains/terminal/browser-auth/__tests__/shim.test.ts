import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { applyBrowserOpenEnvironment, prependPathEntry, writeBrowserOpenShim } from '../shim';

const temporaryDirectories: string[] = [];

async function makeTemporaryDirectory(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-browser-auth-shim-'));
    await chmod(directory, 0o700);
    temporaryDirectories.push(directory);
    return directory;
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
