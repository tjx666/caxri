import { Buffer } from 'node:buffer';
import { constants } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { stripVTControlCharacters } from 'node:util';

import type { StructuredLogger } from '@caxri/system';
import {
    isAccessible,
    logEventCatalog,
    preferredShell,
    safeProcessEnvironment,
} from '@caxri/system';

import { execFileInProcessGroup } from './process-group';

const LOGIN_PATH_MARKER = '__CAXRI_LOGIN_PATH__';
const LOGIN_ENVIRONMENT_START_MARKER = '__CAXRI_LOGIN_ENV_START__';
const LOGIN_ENVIRONMENT_END_MARKER = '__CAXRI_LOGIN_ENV_END__';
const MAX_LOGIN_PATH_BYTES = 32 * 1024;
const MAX_LOGIN_ENVIRONMENT_BYTES = 512 * 1024;
/**
 * Room for shell startup noise around the environment block; anything larger is not a usable environment.
 */
const MAX_LOGIN_SHELL_OUTPUT_BYTES = 1024 * 1024;
const LOGIN_SHELL_TIMEOUT_MS = 5_000;
/**
 * Bookkeeping the probe shell sets about itself (its cwd, nesting depth, last command). Forwarding it would describe
 * the probe, not the user's configuration, and a stale `PWD` contradicts the Agent's real cwd.
 */
const SHELL_SESSION_KEYS = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);
/**
 * Caxri owns this namespace for launch, lifecycle, and endpoint wiring; a startup file must not shadow those values.
 */
const CAXRI_ENVIRONMENT_PREFIX = 'CAXRI_';
const ENVIRONMENT_KEY_PATTERN = /^[A-Z_]\w*$/i;
/**
 * Terminal Host rejects a launch plan whose environment exceeds 512 entries, a 256-character name, or a 64 KiB value
 * (`apps/server/src/terminal-host/launch-plan-schema.ts`). Dropping oversized startup-file variables and capping the
 * count below 512 leaves room for the allowlisted launch context and Caxri's per-launch variables, so a heavy shell
 * setup loses a few variables instead of failing every Agent launch.
 */
const MAX_LOGIN_ENVIRONMENT_ENTRIES = 384;
const MAX_ENVIRONMENT_KEY_LENGTH = 256;
const MAX_ENVIRONMENT_VALUE_LENGTH = 64 * 1024;
const MAX_EXECUTABLE_CACHE_ENTRIES = 32;
/**
 * Minimum age of a login-shell snapshot before a missing executable or an Agent launch re-reads it. Installing a CLI
 * can add a PATH directory (a first Homebrew install, a new version-manager shim) and editing a startup file can add an
 * API key; without a re-read either stays invisible until restart. The floor keeps a machine without the CLI from
 * spawning a login shell on every status poll.
 */
const LOGIN_SHELL_REFRESH_MS = 60_000;
/**
 * One `-lic` run reports PATH on a marker line (kept for shells whose `env` lacks `-0`) and the NUL-delimited exported
 * environment between two markers. The syntax is valid in sh, bash, zsh, and fish.
 */
const LOGIN_SHELL_PROBE = [
    String.raw`printf '\n${LOGIN_PATH_MARKER}%s\n' "$PATH"`,
    `printf '${LOGIN_ENVIRONMENT_START_MARKER}'`,
    'command env -0',
    `printf '${LOGIN_ENVIRONMENT_END_MARKER}'`,
].join('; ');

type RunFile = (
    executable: string,
    arguments_: string[],
    options: {
        cwd?: string;
        env: NodeJS.ProcessEnv;
        maxBuffer: number;
        signal?: AbortSignal;
        timeout: number;
    },
) => Promise<{ stderr: string; stdout: string }>;

/**
 * Every Server-owned command runs in its own process group and is reaped as a whole when it times out; see
 * {@link execFileInProcessGroup}.
 */
const runFile: RunFile = execFileInProcessGroup;

/**
 * Antigravity Desktop/IDE installs a VS Code-style GUI launcher also named `agy` inside `Antigravity.app`. Skip it
 * during PATH discovery so the standalone `agy` CLI (typically in `~/.local/bin/agy`) is resolved instead. Precedent:
 * Kooky `AgentTemplate.swift`, Agent Sessions `AntigravityCLIEnvironment.swift`.
 */
const ANTIGRAVITY_IDE_APP_SEGMENT = '/Antigravity.app/';

async function isAntigravityIdeLauncher(candidate: string): Promise<boolean> {
    if (candidate.includes(ANTIGRAVITY_IDE_APP_SEGMENT)) return true;
    try {
        const resolved = await realpath(candidate);
        return resolved.includes(ANTIGRAVITY_IDE_APP_SEGMENT);
    } catch {
        return false;
    }
}

async function isExecutable(path: string): Promise<boolean> {
    return isAccessible(path, constants.X_OK);
}

function pathDirectories(path: string | undefined): string[] {
    if (!path || Buffer.byteLength(path, 'utf8') > MAX_LOGIN_PATH_BYTES) return [];
    return path.split(delimiter).filter((directory) => isAbsolute(directory));
}

/**
 * What one interactive login-shell probe reported: the validated PATH and the user's exported variables.
 */
interface LoginShellSnapshot {
    path?: string;
    /**
     * Exported variables minus shell bookkeeping and the `CAXRI_*` namespace. Empty when the shell could not print a
     * NUL-delimited environment (no `env -0`), in which case only PATH is known.
     */
    variables: NodeJS.ProcessEnv;
}

/**
 * Why a login-shell probe produced no snapshot. Closed, so a missing Agent variable can be traced to its cause.
 */
type LoginShellFailure =
    'exit' | 'missing_markers' | 'missing_path' | 'output_limit' | 'spawn' | 'timeout';

/**
 * Why an exported variable was left out of the Agent environment. Closed and counted, never named.
 */
type DroppedVariableReason =
    | 'caxri_key'
    | 'entry_limit'
    | 'invalid_name'
    | 'name_too_long'
    | 'session_key'
    | 'value_too_long';

type DroppedVariableCounts = Record<DroppedVariableReason, number>;

/**
 * Whether the probe printed a usable `env -0` block: `missing` for shells without `env -0`, `oversized` past
 * {@link MAX_LOGIN_ENVIRONMENT_BYTES}.
 */
type LoginEnvironmentBlock = 'missing' | 'oversized' | 'parsed';

interface ParsedLoginEnvironment {
    block: LoginEnvironmentBlock;
    dropped: DroppedVariableCounts;
    variables: NodeJS.ProcessEnv;
}

function droppedReason(key: string, valueLength: number): DroppedVariableReason | undefined {
    if (key.length > MAX_ENVIRONMENT_KEY_LENGTH) return 'name_too_long';
    if (valueLength > MAX_ENVIRONMENT_VALUE_LENGTH) return 'value_too_long';
    if (!ENVIRONMENT_KEY_PATTERN.test(key)) return 'invalid_name';
    if (SHELL_SESSION_KEYS.has(key)) return 'session_key';
    if (key.startsWith(CAXRI_ENVIRONMENT_PREFIX)) return 'caxri_key';
    return undefined;
}

function parseLoginEnvironment(block: string | undefined): ParsedLoginEnvironment {
    const variables: NodeJS.ProcessEnv = {};
    const dropped: DroppedVariableCounts = {
        caxri_key: 0,
        entry_limit: 0,
        invalid_name: 0,
        name_too_long: 0,
        session_key: 0,
        value_too_long: 0,
    };
    if (block === undefined) return { block: 'missing', dropped, variables };
    if (Buffer.byteLength(block, 'utf8') > MAX_LOGIN_ENVIRONMENT_BYTES)
        return { block: 'oversized', dropped, variables };
    let count = 0;
    for (const entry of block.split('\0')) {
        if (!entry) continue;
        const separator = entry.indexOf('=');
        const key = separator <= 0 ? '' : entry.slice(0, separator);
        const reason = droppedReason(key, entry.length - separator - 1);
        if (reason) {
            dropped[reason] += 1;
        } else if (count >= MAX_LOGIN_ENVIRONMENT_ENTRIES) {
            dropped.entry_limit += 1;
        } else {
            variables[key] = entry.slice(separator + 1);
            count += 1;
        }
    }
    return { block: 'parsed', dropped, variables };
}

/**
 * Parses the probe output: a marker-prefixed PATH line, then `env -0` output between two markers. Startup files may
 * print banners or terminal escapes before either part, so only marker-delimited text is trusted.
 */
function parseLoginShellOutput(
    stdout: string,
): LoginShellSnapshot & Omit<ParsedLoginEnvironment, 'variables'> & { hasMarker: boolean } {
    const environmentStart = stdout.indexOf(LOGIN_ENVIRONMENT_START_MARKER);
    const environmentEnd = stdout.lastIndexOf(LOGIN_ENVIRONMENT_END_MARKER);
    const environment = parseLoginEnvironment(
        environmentStart !== -1 && environmentEnd > environmentStart
            ? stdout.slice(environmentStart + LOGIN_ENVIRONMENT_START_MARKER.length, environmentEnd)
            : undefined,
    );
    const line = (environmentStart === -1 ? stdout : stdout.slice(0, environmentStart))
        .split(/\r?\n/)
        .map((candidate) => stripVTControlCharacters(candidate).trim())
        .findLast((candidate) => candidate.startsWith(LOGIN_PATH_MARKER));
    const directories = pathDirectories(
        line?.slice(LOGIN_PATH_MARKER.length) ?? environment.variables.PATH,
    );
    return {
        ...environment,
        hasMarker: line !== undefined || environment.block !== 'missing',
        ...(directories.length > 0 && { path: directories.join(delimiter) }),
    };
}

/**
 * Maps an `execFile` rejection onto a closed cause: Node kills a timed-out child (`killed`), reports an overflow with
 * `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`, and gives a numeric `code` for a non-zero exit.
 */
function loginShellFailure(error: unknown): LoginShellFailure {
    const failure = error as { code?: unknown; killed?: unknown } | undefined;
    if (failure?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'output_limit';
    if (failure?.killed === true) return 'timeout';
    if (typeof failure?.code === 'number') return 'exit';
    return 'spawn';
}

/**
 * Directories where the supported Agent CLIs install themselves (the Claude Code native installer, Homebrew on Apple
 * silicon and Intel, Bun, and `~/.local/bin`). Searched after the login-shell PATH, so a login shell that failed or
 * timed out still finds a CLI the user installed in the usual place instead of reporting it missing. The PATH order
 * always wins; this list only adds candidates.
 *
 * @param home The user's home directory.
 */
export function wellKnownExecutableDirectories(home: string): string[] {
    return [
        join(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        join(home, '.claude', 'local'),
        join(home, '.bun', 'bin'),
    ];
}

/**
 * Resolves a fixed executable allowlist against the GUI environment plus a bounded interactive login-shell probe. The
 * probe reports PATH and the user's exported variables; Server commands take only its PATH, while Agent processes take
 * the whole environment so they see what the same Agent would see in the user's own terminal.
 */
export class ExecutableResolver {
    private readonly executableCache = new Map<string, string>();
    /**
     * The newest snapshot request: the probe in flight, or the last one to finish.
     */
    private loginSnapshotRequest: Promise<LoginShellSnapshot | undefined> | undefined;
    /**
     * The probe in flight, shared by every caller until it settles so at most one login shell runs at a time.
     */
    private loginProbe: Promise<LoginShellSnapshot | undefined> | undefined;
    private loginSnapshotRequestedAt = 0;
    /**
     * The result of the last finished probe, served while a newer one runs in the background.
     */
    private settledLoginSnapshot: { snapshot: LoginShellSnapshot | undefined } | undefined;
    /**
     * Bumped by {@link clear} so a probe that started before it cannot publish its result afterwards.
     */
    private loginGeneration = 0;
    private logger: Pick<StructuredLogger, 'write'> | undefined;
    private readonly fallbackDirectories = new Set<string>();

    constructor(
        private readonly sourceEnvironment: () => NodeJS.ProcessEnv = () => process.env,
        private readonly run: RunFile = runFile,
        private readonly now: () => number = Date.now,
        private readonly wellKnownDirectories: () => string[] = () =>
            wellKnownExecutableDirectories(this.sourceEnvironment().HOME ?? homedir()),
    ) {}

    private cache(name: string, path: string): string {
        this.executableCache.delete(name);
        this.executableCache.set(name, path);
        if (this.executableCache.size > MAX_EXECUTABLE_CACHE_ENTRIES) {
            const oldestName = this.executableCache.keys().next().value;
            if (oldestName) this.executableCache.delete(oldestName);
        }
        return path;
    }

    private async findInPath(name: string, path: string | undefined): Promise<string | undefined> {
        for (const directory of pathDirectories(path)) {
            const candidate = join(directory, name);
            // Directories are searched in PATH order and the first executable match wins, so this
            // loop cannot be parallelized with Promise.all without changing which match is picked.
            // eslint-disable-next-line no-await-in-loop -- ordered first-match search, see comment above
            if (!(await isExecutable(candidate))) continue;
            // eslint-disable-next-line no-await-in-loop -- check symlink target only for matching `agy` binaries
            if (name === 'agy' && (await isAntigravityIdeLauncher(candidate))) continue;
            return candidate;
        }
        return undefined;
    }

    /**
     * Shares one in-flight probe between callers. Only the first probe is ever waited for by default: once a snapshot
     * exists, callers get it at once, even while a newer probe runs. A caller that needs fresh startup-file changes
     * passes `maxAgeMs`; an older snapshot is then re-read, in the background when `isBackground` is set (the
     * stale-while-revalidate VS Code applies to its resolved shell environment) and awaited otherwise. A refresh that
     * fails keeps the previous snapshot so one slow shell start cannot strip PATH from a working setup.
     */
    private loginSnapshot(
        maxAgeMs?: number,
        isBackground = false,
    ): Promise<LoginShellSnapshot | undefined> {
        const isStale =
            maxAgeMs !== undefined && this.now() - this.loginSnapshotRequestedAt >= maxAgeMs;
        // A first probe that failed left no snapshot to serve, so a stale read then waits like the first one did.
        const snapshot = this.settledLoginSnapshot?.snapshot;
        if (snapshot && (isBackground || !isStale)) {
            if (isStale) void this.refreshLoginSnapshot();
            return Promise.resolve(snapshot);
        }
        return isStale || !this.loginSnapshotRequest
            ? this.refreshLoginSnapshot()
            : this.loginSnapshotRequest;
    }

    private refreshLoginSnapshot(): Promise<LoginShellSnapshot | undefined> {
        if (this.loginProbe) return this.loginProbe;
        const previous = this.loginSnapshotRequest;
        const generation = this.loginGeneration;
        this.loginSnapshotRequestedAt = this.now();
        const probe = (async () => {
            const snapshot = (await this.readLoginSnapshot()) ?? (await previous);
            if (generation === this.loginGeneration) {
                this.settledLoginSnapshot = { snapshot };
                this.loginProbe = undefined;
            }
            return snapshot;
        })();
        this.loginProbe = probe;
        this.loginSnapshotRequest = probe;
        return probe;
    }

    private async loginPath(maxAgeMs?: number): Promise<string | undefined> {
        return (await this.loginSnapshot(maxAgeMs))?.path;
    }

    /**
     * Runs one probe and logs its outcome: a closed failure reason, or the variable count and per-reason counts of the
     * variables left out. Variable names and values are never logged.
     */
    private async readLoginSnapshot(): Promise<LoginShellSnapshot | undefined> {
        const source = this.sourceEnvironment();
        const shell = preferredShell(source);
        const startedAt = performance.now();
        const fail = (reason: LoginShellFailure): void => {
            this.logger?.write('warn', logEventCatalog.loginShell.probe, {
                durationMs: performance.now() - startedAt,
                fields: { outcome: 'failed', reason },
            });
        };
        let stdout: string;
        try {
            ({ stdout } = await this.run(shell, ['-lic', LOGIN_SHELL_PROBE], {
                env: safeProcessEnvironment(source),
                timeout: LOGIN_SHELL_TIMEOUT_MS,
                maxBuffer: MAX_LOGIN_SHELL_OUTPUT_BYTES,
            }));
        } catch (error) {
            fail(loginShellFailure(error));
            return undefined;
        }
        const { block, dropped, hasMarker, path, variables } = parseLoginShellOutput(stdout);
        if (!path) {
            fail(hasMarker ? 'missing_path' : 'missing_markers');
            return undefined;
        }
        this.logger?.write('info', logEventCatalog.loginShell.probe, {
            durationMs: performance.now() - startedAt,
            fields: {
                outcome: 'read',
                environment: block,
                variables: Object.keys(variables).length,
                ...Object.fromEntries(
                    Object.entries(dropped).map(([reason, count]) => [`dropped_${reason}`, count]),
                ),
            },
        });
        return { path, variables };
    }

    /**
     * Appends the well-known directories a CLI was resolved from, so a spawned process (and the CLI's own subprocesses)
     * can find siblings there even though the failed login probe left PATH without them.
     */
    private withFallbackDirectories(path: string | undefined): string | undefined {
        if (this.fallbackDirectories.size === 0) return path;
        const existing = pathDirectories(path);
        const present = new Set(existing);
        const extra = [...this.fallbackDirectories].filter((directory) => !present.has(directory));
        return [...existing, ...extra].join(delimiter);
    }

    /**
     * Records each login-shell probe's outcome. Server Core attaches its logger at startup; the resolver is created
     * before any logger exists. The returned detach only clears this logger, so a later Core's attach survives an
     * earlier Core's stop.
     */
    attachLogger(logger: Pick<StructuredLogger, 'write'>): () => void {
        this.logger = logger;
        return () => {
            if (this.logger === logger) this.logger = undefined;
        };
    }

    clear(): void {
        this.executableCache.clear();
        this.loginSnapshotRequest = undefined;
        this.loginProbe = undefined;
        this.settledLoginSnapshot = undefined;
        this.loginSnapshotRequestedAt = 0;
        this.loginGeneration += 1;
        this.fallbackDirectories.clear();
    }

    async resolve(requestedExecutable: string): Promise<string | undefined> {
        const requested = requestedExecutable.trim();
        if (!requested || requested.length > 4_096 || requested.includes('\0')) return undefined;
        if (isAbsolute(requested)) return (await isExecutable(requested)) ? requested : undefined;
        if (requested.includes('/')) return undefined;

        const cached = this.executableCache.get(requested);
        if (cached && (await isExecutable(cached))) return cached;
        /**
         * Re-read PATH after a cached install moved or was replaced while Caxri was running.
         */
        if (cached) this.executableCache.delete(requested);

        const source = this.sourceEnvironment();
        const direct = await this.findInPath(requested, source.PATH);
        if (direct) return this.cache(requested, direct);
        // A moved install re-reads PATH, joining any probe already in flight instead of starting one per executable.
        const login = await this.loginPath(cached ? 0 : undefined);
        const discovered = await this.findInPath(requested, login);
        if (discovered) return this.cache(requested, discovered);
        if (this.now() - this.loginSnapshotRequestedAt >= LOGIN_SHELL_REFRESH_MS) {
            const refreshed = await this.findInPath(requested, await this.loginPath(0));
            if (refreshed) return this.cache(requested, refreshed);
        }
        /**
         * Only a login shell that timed out, failed, or printed no PATH leaves just the GUI's launchd PATH, which has
         * none of these directories. A probe that succeeded is authoritative: the user's own PATH lacks the CLI, so it
         * reads as missing (and "not installed" stays hermetic) instead of being found in a directory they never use.
         */
        if ((await this.loginSnapshot())?.path) return undefined;
        const directories = this.wellKnownDirectories();
        const wellKnown = await this.findInPath(requested, directories.join(delimiter));
        if (!wellKnown) return undefined;
        this.fallbackDirectories.add(dirname(wellKnown));
        return this.cache(requested, wellKnown);
    }

    /**
     * The secret-minimized environment for Server-owned commands (Git, `gh`, version probes). Only the login-shell PATH
     * is imported, because the Server's own PATH is whatever launchd gave the GUI; other startup-file variables such as
     * `LANG` or `GIT_*` could change output Caxri parses.
     *
     * @param variables Environment to sanitize and PATH-correct.
     */
    async environment(
        variables: NodeJS.ProcessEnv = this.sourceEnvironment(),
    ): Promise<NodeJS.ProcessEnv> {
        const loginPath = await this.loginPath();
        const base = safeProcessEnvironment(variables);
        const path = this.withFallbackDirectories(loginPath ?? base.PATH);
        return {
            ...base,
            ...(path && { PATH: path }),
        };
    }

    /**
     * The environment an Agent process starts from, matching what the same Agent would inherit in the user's own
     * terminal: every variable the interactive login shell exports (API keys an MCP server reads, proxies, toolchain
     * homes). The allowlisted launch context Caxri itself received still wins, so an isolated `HOME` or `CODEX_HOME`
     * from a test or portable launch is never replaced by a startup-file value; the login-shell PATH wins as
     * everywhere. The snapshot is re-read in the background when older than {@link LOGIN_SHELL_REFRESH_MS}, so editing a
     * startup file reaches a later Agent launch without restarting Server Core, and no launch waits for a login shell
     * once the first probe finished. VS Code resolves a GUI launch's environment the same way: an interactive login
     * shell prints its whole environment between markers (`src/vs/platform/shell/node/shellEnv.ts`).
     *
     * @param variables Launch context to sanitize and layer over the login-shell variables.
     */
    async agentEnvironment(
        variables: NodeJS.ProcessEnv = this.sourceEnvironment(),
    ): Promise<NodeJS.ProcessEnv> {
        const snapshot = await this.loginSnapshot(LOGIN_SHELL_REFRESH_MS, true);
        const base = { ...snapshot?.variables, ...safeProcessEnvironment(variables) };
        const path = this.withFallbackDirectories(snapshot?.path ?? base.PATH);
        return {
            ...base,
            ...(path && { PATH: path }),
        };
    }
}

const serverExecutableResolver = new ExecutableResolver();

export function clearServerExecutableCache(): void {
    serverExecutableResolver.clear();
}

export function resolveServerExecutable(name: string): Promise<string | undefined> {
    return serverExecutableResolver.resolve(name);
}

export function serverProcessEnvironment(
    variables?: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
    return serverExecutableResolver.environment(variables);
}

export function agentProcessEnvironment(variables?: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
    return serverExecutableResolver.agentEnvironment(variables);
}

/**
 * Fires the login-shell probe without waiting for it (issue caxri#1345). `ExecutableResolver.loginSnapshot()` memoizes
 * the in-flight request on the shared resolver, so the first real external command (often Git, from the Project Status
 * refresh moments after startup) reuses this request instead of paying its own login-shell spawn (~0.1s typically, up
 * to `LOGIN_SHELL_TIMEOUT_MS` on a slow shell profile) synchronously on the user's first action. `readLoginSnapshot`
 * already catches its own failures and resolves `undefined`, so this can never produce an unhandled rejection. Server
 * Core calls it before its first startup `await`, so the probe overlaps startup instead of blocking the first command.
 *
 * Returns the detach a stopping Core calls: the probe can finish after `stop()` settled (a slow `$SHELL -lic` under
 * load), and its record must not append into a stopped Core's `logs/` while the caller removes the profile (ENOTEMPTY,
 * issue caxri#3261).
 */
export function warmServerExecutablePath(logger: Pick<StructuredLogger, 'write'>): () => void {
    const detach = serverExecutableResolver.attachLogger(logger);
    void serverProcessEnvironment();
    return detach;
}

export interface ExternalCommandOptions {
    cwd?: string;
    /**
     * Extra variables merged over the resolved login-shell environment.
     */
    env?: NodeJS.ProcessEnv;
    maxBuffer: number;
    signal?: AbortSignal;
    timeout: number;
}

export interface ExternalCommandDependencies {
    environment?: () => Promise<NodeJS.ProcessEnv>;
    resolveExecutable?: (name: string) => Promise<string | undefined>;
    run?: RunFile;
}

/**
 * Runs an external CLI (`gh`, `linear`, `vc`, Agent binaries, …) through the login-shell PATH boundary. A GUI-launched
 * packaged app inherits the constrained macOS launchd PATH without Homebrew-style directories, so Server code must
 * never spawn a bare command name directly: this wrapper owns resolution, the sanitized environment, and the ENOENT
 * contract (`<name> was not found`) that callers map into their own error domains.
 */
export async function runExternalCommand(
    name: string,
    arguments_: readonly string[],
    options: ExternalCommandOptions,
    dependencies: ExternalCommandDependencies = {},
): Promise<{ stderr: string; stdout: string }> {
    const resolveExecutable = dependencies.resolveExecutable ?? resolveServerExecutable;
    const readEnvironment = dependencies.environment ?? serverProcessEnvironment;
    const run = dependencies.run ?? runFile;
    const executable = await resolveExecutable(name);
    if (!executable) {
        const missing = new Error(`${name} was not found`) as NodeJS.ErrnoException;
        missing.code = 'ENOENT';
        throw missing;
    }
    return run(executable, [...arguments_], {
        ...(options.cwd !== undefined && { cwd: options.cwd }),
        env: { ...(await readEnvironment()), ...options.env },
        maxBuffer: options.maxBuffer,
        ...(options.signal && { signal: options.signal }),
        timeout: options.timeout,
    });
}
