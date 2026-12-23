import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { CaxriDatabase } from '../repository';

describe('listProjects', () => {
    /**
     * The list statement is prepared once and reused by every Git summary and Workbench read; a reused statement must
     * still see Projects created, reordered, and deleted after its first run.
     */
    it('reflects changes made after the first read', async () => {
        const temporary = await mkdtemp(join(tmpdir(), 'caxri-project-list-'));
        const directory = await realpath(temporary);
        onTestFinished(() => rm(directory, { recursive: true, force: true }));
        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(() => database.close());
        const roots = ['a', 'b', 'c'].map((name) => join(directory, name));
        await Promise.all(roots.map((root) => mkdir(root)));

        expect(database.listProjects()).toEqual([]);
        const [a, b, c] = roots.map((root) => database.createProject(root));
        expect(database.listProjects().map(({ id }) => id)).toEqual([a.id, b.id, c.id]);

        database.reorderProject(c.id, 0);
        expect(database.listProjects().map(({ id }) => id)).toEqual([c.id, a.id, b.id]);

        database.deleteProject(a.id);
        expect(database.listProjects().map(({ id }) => id)).toEqual([c.id, b.id]);
        const byPath = (left: string, right: string) => left.localeCompare(right);
        expect(database.listProjectRootPaths().toSorted(byPath)).toEqual(
            [roots[1], roots[2]].toSorted(byPath),
        );
    });
});
