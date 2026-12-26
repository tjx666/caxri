import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

import { describe, expect, it } from 'vitest';

import { SessionSearchStore } from '../session-search/store';

describe('Session search store permissions', () => {
    it('restricts the index directory and SQLite files on initial open and corruption rebuild', async () => {
        if (process.platform === 'win32') return;
        const root = await mkdtemp(join(tmpdir(), 'caxri-session-search-perm-'));
        const indexDirectory = join(root, 'index');
        const indexPath = join(indexDirectory, 'session-search.db');
        try {
            await mkdir(indexDirectory, { mode: 0o755 });
            await chmod(indexDirectory, 0o755);
            const first = await SessionSearchStore.open(indexPath);
            first.close();

            expect((await stat(indexDirectory)).mode & 0o777).toBe(0o700);
            expect((await stat(indexPath)).mode & 0o777).toBe(0o600);
            await Promise.all(
                ['-wal', '-shm'].map(async (suffix) => {
                    try {
                        expect((await stat(`${indexPath}${suffix}`)).mode & 0o777).toBe(0o600);
                    } catch (error) {
                        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
                    }
                }),
            );

            // Corrupt the DB so open() drops and recreates it; the rebuilt files must stay owner-only too.
            await writeFile(indexPath, 'not a sqlite database');
            await chmod(indexPath, 0o644);
            const rebuilt = await SessionSearchStore.open(indexPath);
            rebuilt.close();

            expect((await stat(indexDirectory)).mode & 0o777).toBe(0o700);
            expect((await stat(indexPath)).mode & 0o777).toBe(0o600);
        } finally {
            await rm(root, { force: true, recursive: true });
        }
    });
});
