import type { ProcessExplorerWindowController } from '../process-explorer/window';

/**
 * Loads remembered bounds for Process Explorer so the next manual open restores its previous window position. Process
 * Explorer never reopens itself at startup.
 */
export async function reopenAuxiliaryWindowsAtStartup(
    processExplorer: ProcessExplorerWindowController | undefined,
): Promise<void> {
    await processExplorer?.loadPersistedState();
}

/**
 * Runs every window-state persister independently, so one window's failure never drops another's; the first rejection
 * (if any) still surfaces to the caller once every persister has settled. Used at quit to flush the main window's
 * realtime-persisted bounds alongside the two optional windows' bounds/open state, which are otherwise only ever
 * written here.
 */
export async function persistAllWindowState(
    persisters: ReadonlyArray<() => Promise<unknown> | undefined>,
): Promise<void> {
    const results = await Promise.allSettled(
        persisters.map((persist) => {
            /**
             * A persister that throws synchronously, instead of returning a rejected promise, would otherwise throw out
             * of this `.map()` call itself and abort the whole array before `Promise.allSettled` ever runs, skipping
             * every persister queued after it. Catching it here turns that throw into one more settled outcome,
             * preserving the "one failure never drops another's persist" guarantee above.
             */
            try {
                return persist() ?? Promise.resolve();
            } catch (error) {
                return Promise.reject(error instanceof Error ? error : new Error(String(error)));
            }
        }),
    );
    const failure = results.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failure) throw failure.reason as Error;
}
