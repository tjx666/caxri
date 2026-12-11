import type { StructuredLogger } from '@caxri/system';
import { describe, expect, it, vi } from 'vitest';

import type { CaxriDatabase } from '../../db';
import { SWEEP_TOPOLOGY_CONCURRENCY, sweepWorkbenchRoots } from '../sweep';

const binding = (projectId: string) => ({
    projectId,
    workbenchRootProjectId: `${projectId}-worktree`,
});

function setup(isClosed: () => boolean) {
    const entries = [
        { sessionId: 's1', binding: binding('owner-a') },
        { sessionId: 's2', binding: binding('owner-a') },
        { sessionId: 's3', binding: binding('owner-b') },
    ];
    const listSessions = vi.fn();
    const getSessionWorkbenchBinding = vi.fn();
    const database = {
        getProject: (id: string) => ({ id, rootPath: `/root/${id}` }),
        getSessionWorkbenchBinding,
        listActiveWorktreeBindings: () => entries,
        listSessions,
    } as unknown as CaxriDatabase;
    const loadTopology = vi.fn(() => Promise.resolve({ repositoryKey: 'key', worktrees: [] }));
    const validateBinding = vi.fn(() => Promise.resolve(false));
    const run = () =>
        sweepWorkbenchRoots({
            database,
            isClosed,
            loadTopology,
            logger: { write: vi.fn() } as unknown as StructuredLogger,
            validateBinding,
        });
    return { getSessionWorkbenchBinding, listSessions, loadTopology, run, validateBinding };
}

describe('sweepWorkbenchRoots', () => {
    it('reads one topology per owner and validates every bound Session', async () => {
        const { loadTopology, run, validateBinding } = setup(() => false);
        await run();
        expect(loadTopology.mock.calls).toEqual([['/root/owner-a'], ['/root/owner-b']]);
        expect(validateBinding).toHaveBeenCalledTimes(3);
    });

    it('never walks every Session or reads bindings row by row', async () => {
        const { getSessionWorkbenchBinding, listSessions, run } = setup(() => false);
        await run();
        expect(listSessions).not.toHaveBeenCalled();
        expect(getSessionWorkbenchBinding).not.toHaveBeenCalled();
    });

    it('stops at the next boundary once the service closes', async () => {
        let isClosed = false;
        const { loadTopology, run, validateBinding } = setup(() => isClosed);
        validateBinding.mockImplementation(() => {
            isClosed = true;
            return Promise.resolve(false);
        });
        await run();
        expect(validateBinding).toHaveBeenCalledTimes(1);
        // Reads started before the close may finish; none of the later owners is validated.
        expect(loadTopology.mock.calls.length).toBeLessThanOrEqual(2);
    });
});

describe('sweepWorkbenchRoots topology concurrency', () => {
    function manyOwners(count: number, loadTopology: (root: string) => Promise<unknown>) {
        const entries = Array.from({ length: count }, (_, index) => ({
            sessionId: `s${index}`,
            binding: binding(`owner-${index}`),
        }));
        const validated: string[] = [];
        const run = () =>
            sweepWorkbenchRoots({
                database: {
                    getProject: (id: string) => ({ id, rootPath: `/root/${id}` }),
                    listActiveWorktreeBindings: () => entries,
                } as unknown as CaxriDatabase,
                isClosed: () => false,
                loadTopology: loadTopology as never,
                logger: { write: vi.fn() } as unknown as StructuredLogger,
                validateBinding: (sessionId, _binding, topology) => {
                    validated.push(`${sessionId}:${topology.status}`);
                    return Promise.resolve(false);
                },
            });
        return { run, validated };
    }

    it('overlaps owner reads up to the bound while validating in owner order', async () => {
        let active = 0;
        let peak = 0;
        const { run, validated } = manyOwners(10, async () => {
            active += 1;
            peak = Math.max(peak, active);
            await new Promise((resolve) => setTimeout(resolve, 5));
            active -= 1;
            return { repositoryKey: 'key', worktrees: [] };
        });
        await run();
        expect(peak).toBe(SWEEP_TOPOLOGY_CONCURRENCY);
        expect(validated).toEqual(Array.from({ length: 10 }, (_, index) => `s${index}:available`));
    });

    it('fails closed for one owner whose read throws without disturbing the others', async () => {
        const { run, validated } = manyOwners(3, (root) =>
            root.endsWith('owner-1')
                ? Promise.reject(new Error('git failed'))
                : Promise.resolve({ repositoryKey: 'key', worktrees: [] }),
        );
        await run();
        expect(validated).toEqual(['s0:available', 's1:unavailable', 's2:available']);
    });

    it('finishes a wide sweep in about the time of its slowest round, not the sum', async () => {
        const { run } = manyOwners(8, async () => {
            await new Promise((resolve) => setTimeout(resolve, 40));
            return { repositoryKey: 'key', worktrees: [] };
        });
        const startedAt = performance.now();
        await run();
        // Serial reads would take 8 x 40 = 320 ms; four at a time take two rounds.
        expect(performance.now() - startedAt).toBeLessThan(250);
    });
});
