import type { App } from 'electron';

/**
 * Minimum time between two focus-triggered Workbench Root sweeps. A sweep forces a `git worktree list` per owning
 * Project, and production logged 180 of them in 6.6 hours (p50 0.8 s, p95 6.1 s, max 26 s) because every Cmd+Tab back
 * into Caxri started one. Two minutes keeps that cost off quick app switching while a worktree deleted outside Caxri is
 * still noticed on the first focus after the window closes. Nothing waits on the sweep for correctness: selecting or
 * resuming a Session validates its own binding, and the Git metadata watcher already reacts to `worktree remove`.
 */
export const WORKBENCH_ROOT_SWEEP_COOLDOWN_MS = 120_000;

/**
 * Re-opens the primary window when the app is activated and re-validates Workbench Roots when a window gains focus, at
 * most once per {@link WORKBENCH_ROOT_SWEEP_COOLDOWN_MS} and never while a previous sweep is still running. Both
 * listeners are synchronous, so a failed validation pass surfaces on the next one instead of throwing: a failed sweep
 * does not start the cooldown, so the next focus retries it. Closing the last window quits nothing: macOS keeps the
 * Desktop client alive, and the independently supervised Server survives either way.
 */
export function installActivationHandlers(options: {
    app: Pick<App, 'on'>;
    /**
     * Test seam; production uses the wall clock.
     */
    now?: () => number;
    openMainWindow: () => void;
    validateWorkbenchRoots: () => Promise<unknown>;
}): void {
    const now = options.now ?? Date.now;
    let lastStartedAt: number | undefined;
    let isInFlight = false;
    const sweep = async (): Promise<void> => {
        try {
            await options.validateWorkbenchRoots();
        } catch {
            lastStartedAt = undefined;
        } finally {
            isInFlight = false;
        }
    };
    const validate = (): void => {
        if (isInFlight) return;
        const startedAt = now();
        if (
            lastStartedAt !== undefined &&
            startedAt - lastStartedAt < WORKBENCH_ROOT_SWEEP_COOLDOWN_MS
        )
            return;
        isInFlight = true;
        lastStartedAt = startedAt;
        void sweep();
    };
    options.app.on('activate', () => {
        options.openMainWindow();
        validate();
    });
    options.app.on('browser-window-focus', validate);
    options.app.on('window-all-closed', () => {});
}
