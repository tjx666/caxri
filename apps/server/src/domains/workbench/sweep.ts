import type { StructuredLogger } from '@caxri/system';

import type { CaxriDatabase } from '../db';
import type { GitWorktreeTopology } from '../git';
import { SweepTimer } from './sweep-timing';

export type TopologyValidation =
    { status: 'available'; topology: GitWorktreeTopology } | { status: 'unavailable' };

type SessionBinding = NonNullable<ReturnType<CaxriDatabase['getSessionWorkbenchBinding']>>;

interface SweepOptions {
    database: CaxriDatabase;
    /**
     * True once the owning service is closing; the sweep then stops at the next owner or binding boundary.
     */
    isClosed(): boolean;
    loadTopology(ownerRoot: string): Promise<GitWorktreeTopology>;
    logger: StructuredLogger;
    validateBinding(
        sessionId: string,
        binding: SessionBinding,
        topologyValidation: TopologyValidation,
        timer: SweepTimer,
    ): Promise<boolean>;
}

/**
 * How many owning Projects read their Git topology at once. Each read is one `git worktree list` behind the shared Git
 * command budget, so a small bound shortens the sweep without crowding out interactive Git work.
 */
export const SWEEP_TOPOLOGY_CONCURRENCY = 4;

interface LoadedTopology {
    endedAt: number;
    startedAt: number;
    validation: TopologyValidation;
}

/**
 * Starts each owner's topology read in order, at most {@link SWEEP_TOPOLOGY_CONCURRENCY} at a time, and returns one
 * never-rejecting promise per owner. A closed service stops starting reads; an owner without a Project or whose read
 * throws resolves `unavailable`, so every Session in its group receives the same fail-closed result.
 */
function prefetchTopologies(
    owners: ReadonlyArray<{ ownerProjectId: string; ownerRoot: string | undefined }>,
    options: Pick<SweepOptions, 'isClosed' | 'loadTopology'>,
): Map<string, Promise<LoadedTopology>> {
    const results = new Map<string, Promise<LoadedTopology>>();
    const resolvers: Array<(loaded: LoadedTopology) => void> = [];
    for (const { ownerProjectId } of owners)
        results.set(
            ownerProjectId,
            new Promise<LoadedTopology>((resolve) => {
                resolvers.push(resolve);
            }),
        );
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < owners.length) {
            const index = next;
            next += 1;
            const { ownerRoot } = owners[index];
            const startedAt = performance.now();
            let validation: TopologyValidation = { status: 'unavailable' };
            if (ownerRoot && !options.isClosed())
                try {
                    validation = {
                        status: 'available',
                        // eslint-disable-next-line no-await-in-loop -- the worker's own bounded queue
                        topology: await options.loadTopology(ownerRoot),
                    };
                } catch {
                    // Fail closed for the owner's whole group.
                }
            resolvers[index]({ endedAt: performance.now(), startedAt, validation });
        }
    };
    for (let slot = 0; slot < Math.min(SWEEP_TOPOLOGY_CONCURRENCY, owners.length); slot += 1)
        void worker();
    return results;
}

/**
 * Revalidates the Workbench Root binding of every unarchived Session, grouped by owning Project so each owner's Git
 * topology is read once, and logs a per-phase breakdown when the sweep is slow. An archived Session is skipped so a
 * focus-triggered sweep costs what the visible Workbench costs; selecting the Session validates it.
 */
export async function sweepWorkbenchRoots(options: SweepOptions): Promise<void> {
    const timer = new SweepTimer(options.logger);
    const listStartedAt = timer.mark();
    const groups = new Map<string, Array<{ binding: SessionBinding; sessionId: string }>>();
    const entries = options.database.listActiveWorktreeBindings();
    for (const entry of entries) {
        const group = groups.get(entry.binding.projectId) ?? [];
        group.push(entry);
        groups.set(entry.binding.projectId, group);
    }
    const bindingCount = entries.length;
    // `sessionCount` is the Sessions this sweep considered, which no longer includes archived ones.
    timer.listed(listStartedAt, entries.length, bindingCount);
    /**
     * Topology reads are independent, read-only Git discovery, so they run ahead with bounded concurrency; a serial
     * walk over 14 owners took a median of 0.8 s and up to 26 s. Everything that mutates Session bindings stays
     * sequential and in owner order: this sweep gates Workbench Root filesystem authorization, so an unexpected throw
     * must stop the remaining validations instead of letting concurrently dispatched entries finish mutating Session
     * bindings after the failure.
     */
    const topologies = prefetchTopologies(
        groups
            .keys()
            .map((ownerProjectId) => ({
                ownerProjectId,
                ownerRoot: options.database.getProject(ownerProjectId)?.rootPath,
            }))
            .toArray(),
        options,
    );
    for (const [ownerProjectId, ownerEntries] of groups) {
        if (options.isClosed()) return;
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- reads already run concurrently, see above
        const loaded = await topologies.get(ownerProjectId)!; // eslint-disable-line no-await-in-loop -- see above
        timer.topology(ownerProjectId, ownerEntries.length, loaded.startedAt, loaded.endedAt);
        for (const entry of ownerEntries) {
            if (options.isClosed()) return;
            // react-doctor-disable-next-line react-doctor/async-await-in-loop -- fail-fast ordering, see above
            await options.validateBinding(entry.sessionId, entry.binding, loaded.validation, timer); // eslint-disable-line no-await-in-loop -- fail-fast ordering, see above
        }
    }
    timer.finish();
}
