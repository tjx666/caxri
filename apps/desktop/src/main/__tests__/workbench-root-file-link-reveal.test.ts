import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => ({
    clipboard: { writeText: vi.fn() },
    dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn() },
    shell: { openPath: vi.fn(() => Promise.resolve('')), showItemInFolder: vi.fn() },
}));
vi.mock('electron', () => electronMock);

import { workbenchRootHarness } from './support/workbench-root-harness';

const { authority, server } = workbenchRootHarness(electronMock.dialog);

const scratchDirectories: string[] = [];

async function scratch(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-open-in-browser-'));
    scratchDirectories.push(directory);
    return directory;
}

/**
 * Server Core's resolution of a path outside every Project: the lexical path, unresolved and unchecked.
 */
function externalLink(path: string) {
    return vi.fn(() =>
        Promise.resolve({
            status: 'external',
            path,
            sourceSessionId: 'source-session',
            trusted: false,
        }),
    );
}

afterEach(async () => {
    const directories = [...scratchDirectories];
    scratchDirectories.length = 0;
    await Promise.all(
        directories.map((directory) => rm(directory, { recursive: true, force: true })),
    );
});

describe('revealTerminalFileLink', () => {
    it.each([
        {
            status: 'external',
            path: '/outside/notes.ts',
            sourceSessionId: 'source-session',
            trusted: false,
        },
        {
            status: 'authorized',
            kind: 'file',
            identity: {
                device: '2',
                inode: '20',
                root: { path: '/project', device: '1', inode: '10' },
            },
            path: '/project/file.ts',
            projectId: 'project-1',
            sourceSessionId: 'source-session',
        },
    ])('reveals a $status link in Finder without prompting', async (resolution) => {
        electronMock.dialog.showMessageBox.mockClear();
        const request = vi.fn((method: string) =>
            method === 'terminal.fileLink.resolve'
                ? Promise.resolve(resolution)
                : Promise.reject(new Error(`Unexpected method: ${method}`)),
        );
        const { instance } = authority({ getServer: server(request) });

        await expect(
            instance.revealTerminalFileLink({
                terminalId: 'terminal-1',
                target: 'notes.ts',
                action: 'reveal',
            }),
        ).resolves.toEqual({ revealed: true });
        expect(electronMock.shell.showItemInFolder).toHaveBeenLastCalledWith(resolution.path);
        expect(electronMock.dialog.showMessageBox).not.toHaveBeenCalled();
    });

    it('returns ambiguous candidates instead of revealing one of them', async () => {
        electronMock.shell.showItemInFolder.mockClear();
        const ambiguous = {
            status: 'ambiguous',
            candidates: [
                { path: '/a/x.ts', relativePath: 'x.ts', projectId: 'a', projectTitle: 'A' },
                { path: '/b/x.ts', relativePath: 'x.ts', projectId: 'b', projectTitle: 'B' },
            ],
            truncated: false,
            sourceSessionId: 'source-session',
        };
        const request = vi.fn(() => Promise.resolve(ambiguous));
        const { instance } = authority({ getServer: server(request) });

        await expect(
            instance.revealTerminalFileLink({
                terminalId: 'terminal-1',
                target: 'x.ts',
                action: 'reveal',
            }),
        ).resolves.toEqual({
            status: 'ambiguous',
            candidates: ambiguous.candidates,
            truncated: false,
        });
        expect(electronMock.shell.showItemInFolder).not.toHaveBeenCalled();
    });

    it('opens an HTML page outside every Project in the browser without prompting', async () => {
        electronMock.dialog.showMessageBox.mockClear();
        const page = join(await scratch(), 'daily.html');
        await writeFile(page, '<p>report</p>');
        const { instance } = authority({ getServer: server(externalLink(page)) });

        await expect(
            instance.revealTerminalFileLink({
                terminalId: 'terminal-1',
                target: page,
                action: 'openInBrowser',
            }),
        ).resolves.toEqual({ revealed: true });
        expect(electronMock.shell.openPath).toHaveBeenLastCalledWith(await realpath(page));
        expect(electronMock.dialog.showMessageBox).not.toHaveBeenCalled();
    });

    it('refuses to hand a file that is not an HTML page to its default application', async () => {
        electronMock.shell.openPath.mockClear();
        const script = join(await scratch(), 'run.command');
        await writeFile(script, 'echo run\n', { mode: 0o755 });
        const { instance } = authority({ getServer: server(externalLink(script)) });

        await expect(
            instance.revealTerminalFileLink({
                terminalId: 'terminal-1',
                target: script,
                action: 'openInBrowser',
            }),
        ).rejects.toMatchObject({ code: 'VALIDATION' });
        expect(electronMock.shell.openPath).not.toHaveBeenCalled();
    });

    it.each([
        {
            name: 'an app bundle',
            make: async (directory: string) => {
                const bundle = join(directory, 'Tool.app');
                await mkdir(bundle);
                return bundle;
            },
        },
        {
            name: 'a script',
            make: async (directory: string) => {
                const script = join(directory, 'run.command');
                await writeFile(script, 'echo run\n', { mode: 0o755 });
                return script;
            },
        },
    ])('refuses an HTML-named symlink to $name outside every Project', async ({ make }) => {
        electronMock.shell.openPath.mockClear();
        const directory = await scratch();
        const link = join(directory, 'report.html');
        await symlink(await make(directory), link);
        const { instance } = authority({ getServer: server(externalLink(link)) });

        await expect(
            instance.revealTerminalFileLink({
                terminalId: 'terminal-1',
                target: link,
                action: 'openInBrowser',
            }),
        ).rejects.toMatchObject({ code: 'VALIDATION' });
        expect(electronMock.shell.openPath).not.toHaveBeenCalled();
    });

    it('refuses a missing page instead of handing its name to the default application', async () => {
        electronMock.shell.openPath.mockClear();
        const page = join(await scratch(), 'gone.html');
        const { instance } = authority({ getServer: server(externalLink(page)) });

        await expect(
            instance.revealTerminalFileLink({
                terminalId: 'terminal-1',
                target: page,
                action: 'openInBrowser',
            }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        expect(electronMock.shell.openPath).not.toHaveBeenCalled();
    });
});
