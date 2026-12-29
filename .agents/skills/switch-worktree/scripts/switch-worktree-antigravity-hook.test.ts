import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { runCapture } from './process';
import { runCli } from './switch-worktree';

const temporaryDirectories: string[] = [];

async function createRepo(): Promise<string> {
    const temporary = await mkdtemp(join(tmpdir(), 'caxri-antigravity-hook-'));
    temporaryDirectories.push(temporary);
    const root = join(temporary, 'repository');
    await mkdir(root);
    await runCapture('git', ['init', '-b', 'main'], root);
    await runCapture('git', ['config', 'user.email', 'caxri@example.invalid'], root);
    await runCapture('git', ['config', 'user.name', 'Caxri Test'], root);
    await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8');
    await runCapture('git', ['add', 'README.md'], root);
    await runCapture('git', ['commit', '-m', 'initial'], root);
    return root;
}

afterEach(async () => {
    const directoriesToRemove = [...temporaryDirectories];
    temporaryDirectories.length = 0;
    await Promise.all(
        directoriesToRemove.map((directory) => rm(directory, { force: true, recursive: true })),
    );
});

describe('switch-worktree orphans --antigravity-hook', () => {
    it('emits strict protojson for Antigravity SessionStart orphan scans and rejects invalid flag combinations', async () => {
        const root = await createRepo();
        const previousCwd = process.cwd();
        const output = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            process.chdir(root);
            await runCli(['orphans', '--antigravity-hook']);
            expect(output).toHaveBeenCalledWith('{}');
            await expect(runCli(['orphans', '--antigravity-hook', '--json'])).rejects.toThrow(
                '--antigravity-hook cannot be combined with --json',
            );
            await expect(runCli(['list', '--antigravity-hook'])).rejects.toThrow(
                '--antigravity-hook is only supported by orphans',
            );
        } finally {
            process.chdir(previousCwd);
            output.mockRestore();
        }
    });
});
