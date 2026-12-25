import type { UsageLimit } from '@caxri/protocol';

import { runExternalCommand } from '../../../executables';
import { clearStoreReadFailure, reportStoreReadFailure } from './diagnostics/store-read-failures';

/**
 * Antigravity's own quota answer: `agy usage --json` (added in `agy` 1.5.22) reads the account's quota without a model
 * turn (its answer reports `num_turns: 0` and zero tokens, verified on `agy` 1.5.28), so reading it spends no quota. It
 * needs no credential from Caxri: the CLI signs in with its own stored login, and a signed-out CLI prints a sign-in
 * error on stderr and exits 1 instead of waiting, because the command runs without a stdin to paste a code into.
 *
 * It replaces `agy -p /usage --output-format json`, which prints the same JSON but goes through print mode: with
 * `disableSlashCommands` in the user's `settings.json`, `/usage` is sent to the model as a prompt, so every reading
 * would start a billed turn and save a `/usage` conversation into the user's history (verified on `agy` 1.5.28). T3
 * Code reads quota through the same subcommand.
 *
 * The answer groups models that share a quota ("Gemini Models", "Claude and GPT models"), each with buckets named by
 * their window (`5h`, `weekly`, `monthly`) and the fraction still left.
 */
export const ANTIGRAVITY_USAGE_ARGUMENTS = ['usage', '--json'] as const;

/**
 * What `agy usage` prints on stderr when signed out (`Error: Please sign in to view account usage. ...` on 1.5.28), or
 * the authentication error an older answer carried in its JSON `error`.
 */
const SIGNED_OUT_PATTERN = /authenticat|log ?in|sign ?in/iu;

/**
 * API-key billing carries no subscription quota; do not mistake it for a signed-out account (Paseo / Agent Sessions).
 */
const API_KEY_AUTH_PATTERN = /GEMINI_API_KEY|api[ _-]?key/iu;

/**
 * Helper-process flags keeping `agy` background probes from launching auto-updates or browser OAuth prompts. Precedent:
 * Paseo PR #12865, Orca `antigravity-usage-command.ts`, Synara `antigravity.ts`.
 */
export const ANTIGRAVITY_HELPER_ENVIRONMENT: Readonly<Record<string, string>> = {
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    NO_BROWSER: 'true',
};

const USAGE_TIMEOUT_MS = 20_000;

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Window lengths by the name `/usage` gives a bucket's `window`, and the plan scope each one is.
 */
const WINDOWS: Readonly<
    Partial<Record<string, { minutes: number; scope?: 'session' | 'weekly' }>>
> = {
    '5h': { minutes: 300, scope: 'session' },
    'weekly': { minutes: 10_080, scope: 'weekly' },
    'monthly': { minutes: 43_200 },
};

/**
 * The usage contract keeps at most four windows per provider: two model groups with a 5-hour and a weekly window each.
 */
const MAX_WINDOWS = 4;

export type AntigravityUsageAnswer =
    | { status: 'signedIn'; limit: Omit<UsageLimit, 'provider'> }
    | { status: 'signedOut' }
    | { status: 'unknown' };

/**
 * A model group's short name as the Chat shows it: `Gemini Models` reads `Gemini`, `Claude and GPT models` reads
 * `Claude & GPT`.
 */
export function antigravityGroupLabel(name: string): string {
    return name
        .trim()
        .replace(/\s+models$/iu, '')
        .replaceAll(/\s+and\s+/giu, ' & ')
        .slice(0, 80);
}

function readWindows(groups: unknown[]): UsageLimit['windows'] {
    const candidates: Array<{ groupIndex: number; window: UsageLimit['windows'][number] }> = [];
    for (const [groupIndex, group] of groups.entries()) {
        if (!isRecord(group) || !Array.isArray(group.buckets)) continue;
        const groupName = stringField(group.name);
        const label = groupName ? antigravityGroupLabel(groupName) : undefined;
        for (const bucket of group.buckets) {
            const window = bucketWindow(bucket, label);
            if (window) candidates.push({ groupIndex, window });
        }
    }
    // Keep the shortest windows across all groups before capping at MAX_WINDOWS so a `monthly` bucket in an earlier
    // group cannot crowd out an active `5h` or `weekly` window in a later group, then restore group order.
    return candidates
        .toSorted(
            (left, right) =>
                left.window.windowMinutes - right.window.windowMinutes ||
                left.groupIndex - right.groupIndex,
        )
        .slice(0, MAX_WINDOWS)
        .toSorted(
            (left, right) =>
                left.groupIndex - right.groupIndex ||
                left.window.windowMinutes - right.window.windowMinutes,
        )
        .map(({ window }) => window);
}

/**
 * One quota bucket as a plan window, or `undefined` for a disabled bucket or one with an unknown window or fraction.
 */
function bucketWindow(
    bucket: unknown,
    label: string | undefined,
): UsageLimit['windows'][number] | undefined {
    if (!isRecord(bucket) || bucket.disabled === true) return undefined;
    const window = WINDOWS[stringField(bucket.window)?.trim().toLowerCase() ?? ''];
    const remaining = bucket.remaining_fraction;
    if (!window || typeof remaining !== 'number' || !Number.isFinite(remaining)) return undefined;
    const resetsAt = Date.parse(stringField(bucket.reset_time) ?? '');
    return {
        windowMinutes: window.minutes,
        usedPercent: Math.min(100, Math.max(0, (1 - remaining) * 100)),
        ...(Number.isFinite(resetsAt) && resetsAt > 0 && { resetsAt }),
        ...(window.scope && { scope: window.scope }),
        ...(label && { group: label }),
    };
}

/**
 * Parses what `agy usage --json` printed (untrusted). A signed-out CLI prints no JSON, only a sign-in error on stderr.
 * Any other answer that is not JSON, or an error other than authentication, is `unknown`.
 */
export function parseAntigravityUsage(
    stdout: string,
    now: number,
    stderr = '',
): AntigravityUsageAnswer {
    let answer: unknown;
    try {
        answer = JSON.parse(stdout);
    } catch {
        if (API_KEY_AUTH_PATTERN.test(stderr)) return { status: 'unknown' };
        if (SIGNED_OUT_PATTERN.test(stderr)) return { status: 'signedOut' };
        reportStoreReadFailure('usageCommand', 'parse');
        return { status: 'unknown' };
    }
    if (!isRecord(answer)) {
        reportStoreReadFailure('usageCommand', 'shape');
        return { status: 'unknown' };
    }
    if (answer.status !== 'SUCCESS') {
        const errorText = stringField(answer.error) ?? '';
        if (API_KEY_AUTH_PATTERN.test(errorText)) return { status: 'unknown' };
        if (SIGNED_OUT_PATTERN.test(errorText)) return { status: 'signedOut' };
        reportStoreReadFailure('usageCommand', 'shape');
        return { status: 'unknown' };
    }
    const command = isRecord(answer.command) ? answer.command : undefined;
    const data = isRecord(command?.data) ? command.data : undefined;
    const groups = Array.isArray(data?.groups) ? data.groups : [];
    clearStoreReadFailure('usageCommand');
    return { status: 'signedIn', limit: { observedAt: now, windows: readWindows(groups) } };
}

export interface AntigravityUsageCommandOptions {
    executable: string;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    now?: () => number;
    run?: typeof runExternalCommand;
}

/**
 * Runs `agy usage` once. A command that exits non-zero still printed its answer (a signed-out CLI exits 1 with the
 * reason on stderr), so the failure's output is parsed too; a spawn failure or timeout is `unknown`.
 */
export async function readAntigravityUsage(
    options: AntigravityUsageCommandOptions,
): Promise<AntigravityUsageAnswer> {
    const run = options.run ?? runExternalCommand;
    const now = options.now ?? Date.now;
    let stdout: string;
    let stderr = '';
    try {
        ({ stdout, stderr } = await run(options.executable, ANTIGRAVITY_USAGE_ARGUMENTS, {
            ...(options.cwd !== undefined && { cwd: options.cwd }),
            env: { ...ANTIGRAVITY_HELPER_ENVIRONMENT, ...options.env },
            maxBuffer: 256 * 1024,
            timeout: USAGE_TIMEOUT_MS,
        }));
    } catch (error) {
        const failure = error as { killed?: unknown; stderr?: unknown; stdout?: unknown };
        if (failure.killed === true || typeof failure.stdout !== 'string') {
            reportStoreReadFailure('usageCommand', failure.killed === true ? 'timeout' : 'spawn');
            return { status: 'unknown' };
        }
        stdout = failure.stdout;
        if (typeof failure.stderr === 'string') stderr = failure.stderr;
    }
    return parseAntigravityUsage(stdout, now(), stderr);
}
