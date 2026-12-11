import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { APPROVED_ROOT_REALPATH_TTL_MS, ApprovedRootRealpaths } from '../approved-root-realpaths';

async function setup() {
    const temporary = await mkdtemp(join(tmpdir(), 'caxri-approved-roots-'));
    const directory = await realpath(temporary);
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const present = join(directory, 'present');
    const removed = join(directory, 'removed');
    await mkdir(present);
    await mkdir(removed);
    const clock = { now: 1_000_000 };
    return { resolver: new ApprovedRootRealpaths(() => clock.now), present, removed, clock };
}

describe('ApprovedRootRealpaths', () => {
    it('drops roots that no longer exist', async () => {
        const { resolver, present, removed } = await setup();
        await rm(removed, { recursive: true });
        expect(await resolver.resolve([present, removed])).toEqual([present]);
    });

    /**
     * Production: every Git summary resolved ~2,000 roots, about half of them deleted worktrees, and each missing one
     * threw an `ENOENT` error with a stack.
     */
    it('answers repeated summaries from one resolution until the interval ends', async () => {
        const { resolver, present, removed, clock } = await setup();
        const roots = [present, removed];
        const first = resolver.resolve(roots);
        expect(resolver.resolve(roots)).toBe(first);
        await first;
        await rm(removed, { recursive: true });
        expect(await resolver.resolve(roots)).toEqual([present, removed]);

        clock.now += APPROVED_ROOT_REALPATH_TTL_MS;
        expect(await resolver.resolve(roots)).toEqual([present]);
    });

    it('resolves again for a forced refresh or a different set of roots', async () => {
        const { resolver, present, removed } = await setup();
        await resolver.resolve([present, removed]);
        await rm(removed, { recursive: true });
        expect(await resolver.resolve([present, removed], { force: true })).toEqual([present]);
        expect(await resolver.resolve([present])).toEqual([present]);
    });

    it('treats a clock that moved backward as expired', async () => {
        const { resolver, present, removed, clock } = await setup();
        await resolver.resolve([present, removed]);
        await rm(removed, { recursive: true });
        clock.now -= 1;
        expect(await resolver.resolve([present, removed])).toEqual([present]);
    });
});
