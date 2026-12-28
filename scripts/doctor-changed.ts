import type { SpawnOptions } from 'node:child_process';
import process from 'node:process';

import { runChildProcess } from './exec';

const ZERO_SHA = /^0+$/;

/**
 * `react-doctor`'s `shouldUseTui` checks `process.stdin.isTTY` regardless of `--yes`, so keeping `stdin` non-TTY
 * suppresses both interactive project-selection prompts and blocking Ink TUI landing screens in local PTY terminals
 * without faking `CI=1`.
 */
export const DOCTOR_SPAWN_OPTIONS: SpawnOptions = {
    stdio: ['ignore', 'inherit', 'inherit'],
};

export function createDoctorCommand(environment: NodeJS.ProcessEnv): string[] {
    const requestedBase = environment.CAXRI_REACT_DOCTOR_BASE?.trim();

    /**
     * GitHub reports an all-zero `before` SHA for an initial branch push, which has no diff base.
     */
    if (requestedBase && ZERO_SHA.test(requestedBase)) return ['run', 'doctor'];

    // Intentional `||`: a whitespace-only trimmed env var must also fall back to the default
    // base, not be kept as `''`.
    // oxlint-disable-next-line typescript/prefer-nullish-coalescing -- see comment above
    const base = requestedBase || 'origin/main';
    /**
     * React Doctor's changed scope reads only `git diff` against the base, so a new file not yet committed passed the
     * local gate and failed CI's. `--include-untracked` adds `git ls-files --others --exclude-standard`.
     */
    return ['run', 'doctor', '--', '--scope', 'changed', '--base', base, '--include-untracked'];
}

async function runDoctor(): Promise<number> {
    return runChildProcess('bun', createDoctorCommand(process.env), DOCTOR_SPAWN_OPTIONS, {
        nullExitCode: 1,
    });
}

if (import.meta.main) process.exitCode = await runDoctor();
