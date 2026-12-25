import type { AgentProvider } from '@caxri/protocol';
import { readBoundedRegularFileText, readE2EAgentPolicy } from '@caxri/system';

import { runExternalCommand } from '../executables';
import { ANTIGRAVITY_HELPER_ENVIRONMENT } from './providers/antigravity/usage-command';

/**
 * What a CLI's own status command says about its sign-in. `unknown` covers a provider without such a command, a
 * failure, a timeout, and an answer Caxri does not recognize, so only an explicit "signed out" reaches the menus.
 */
export type AgentSignInStatus = 'signedIn' | 'signedOut' | 'unknown';

interface CommandOutcome {
    /**
     * The exit code, or `undefined` when the command did not exit on its own (spawn failure, timeout, kill).
     */
    exitCode: number | undefined;
    /**
     * Read only by parsers whose CLI reports a status on stderr, such as a signed-out `agy login --status`.
     */
    stderr?: string;
    stdout: string;
}

interface SignInCommand {
    arguments_: readonly string[];
    parse: (outcome: CommandOutcome) => AgentSignInStatus;
    /**
     * Optional environment variables merged into the status command, such as Antigravity helper flags.
     */
    env?: Readonly<Record<string, string>>;
    /**
     * How long the command may run; defaults to {@link SIGN_IN_TIMEOUT_MS}.
     */
    timeoutMs?: number;
}

/**
 * `claude auth status --json` prints `{"loggedIn": ...}` and exits 1 when signed out. It already counts an API key or a
 * third-party provider (`ANTHROPIC_API_KEY`, Bedrock, Vertex) from the environment as signed in, so Caxri does not
 * second-guess the authentication method.
 */
export function parseClaudeAuthStatus({ stdout }: CommandOutcome): AgentSignInStatus {
    try {
        const answer = JSON.parse(stdout) as { loggedIn?: unknown };
        if (answer.loggedIn === true) return 'signedIn';
        if (answer.loggedIn === false) return 'signedOut';
    } catch {
        // Not JSON: an older CLI without `auth status`, or an error message.
    }
    return 'unknown';
}

/**
 * `codex login status` exits 0 when signed in and 1 with `Not logged in` when not. Any other failure is unknown.
 */
export function parseCodexLoginStatus({ exitCode, stdout }: CommandOutcome): AgentSignInStatus {
    if (exitCode === 0) return 'signedIn';
    return exitCode === 1 && /not logged in/i.test(stdout) ? 'signedOut' : 'unknown';
}

/**
 * `agy login --status` (added in `agy` 1.5.28) checks local authentication without a network round trip: exit 0 for
 * Google OAuth or `GEMINI_API_KEY`, exit 1 with `not signed in` when signed out. Any other failure is unknown.
 */
export const ANTIGRAVITY_LOGIN_STATUS_ARGUMENTS = ['login', '--status'] as const;

export function parseAntigravityLoginStatus({
    exitCode,
    stderr,
    stdout,
}: CommandOutcome): AgentSignInStatus {
    if (exitCode === 0) return 'signedIn';
    return exitCode === 1 && /\bnot signed in\b/iu.test(`${stdout}\n${stderr ?? ''}`)
        ? 'signedOut'
        : 'unknown';
}

/**
 * Providers whose CLI answers a sign-in question without starting a conversation. Grok Build has no such command, so
 * its status stays unknown rather than being guessed from files it owns.
 */
const SIGN_IN_COMMANDS: Partial<Record<AgentProvider, SignInCommand>> = {
    antigravity: {
        arguments_: ANTIGRAVITY_LOGIN_STATUS_ARGUMENTS,
        env: ANTIGRAVITY_HELPER_ENVIRONMENT,
        parse: parseAntigravityLoginStatus,
    },
    claude: { arguments_: ['auth', 'status', '--json'], parse: parseClaudeAuthStatus },
    codex: { arguments_: ['login', 'status'], parse: parseCodexLoginStatus },
};

const SIGN_IN_TIMEOUT_MS = 8_000;
/**
 * How long a definite answer (`signedIn` or `signedOut`) is served without a background refresh. Past it the last
 * answer is still returned at once and a refresh starts behind it (stale-while-revalidate), so the menus never wait on
 * a status command after the first one. A user who signs in from a Terminal sees the marker go on the open after the
 * refresh lands, or at once through an explicit `refresh` read.
 */
const SIGN_IN_FRESH_MS = 120_000;
/**
 * An `unknown` answer (timeout, failure) is retried sooner, because it carries no evidence worth holding on to.
 */
const SIGN_IN_UNKNOWN_FRESH_MS = 30_000;
/**
 * How long a read with nothing cached waits for the status command before answering `unknown` and letting the command
 * finish in the background, so menus never hang on a slow CLI status check.
 */
const SIGN_IN_FIRST_READ_BUDGET_MS = 1_500;

type RunCommand = (
    executable: string,
    arguments_: readonly string[],
    timeoutMs: number,
    environment?: Readonly<Record<string, string>>,
) => Promise<CommandOutcome>;

async function runStatusCommand(
    executable: string,
    arguments_: readonly string[],
    timeoutMs: number,
    environment?: Readonly<Record<string, string>>,
): Promise<CommandOutcome> {
    try {
        const { stderr, stdout } = await runExternalCommand(executable, arguments_, {
            maxBuffer: 256 * 1024,
            timeout: timeoutMs,
            ...(environment && { env: environment }),
        });
        return { exitCode: 0, stderr, stdout };
    } catch (error) {
        const failure = error as {
            code?: unknown;
            killed?: unknown;
            stderr?: unknown;
            stdout?: unknown;
        };
        return {
            exitCode:
                failure.killed !== true && typeof failure.code === 'number'
                    ? failure.code
                    : undefined,
            stderr: typeof failure.stderr === 'string' ? failure.stderr : '',
            stdout: typeof failure.stdout === 'string' ? failure.stdout : '',
        };
    }
}

/**
 * E2E seam: fake Agent executables cannot all answer status commands, so under the fake-Agent policy the status comes
 * from an optional `<executable>.sign-in` file (`signedIn` or `signedOut`) instead of running the fake. No file means
 * unknown, which keeps every existing spec free of a marker.
 */
async function readE2ESignInStatus(executable: string): Promise<AgentSignInStatus> {
    try {
        const recorded = (await readBoundedRegularFileText(`${executable}.sign-in`, 64)).trim();
        return recorded === 'signedIn' || recorded === 'signedOut' ? recorded : 'unknown';
    } catch {
        return 'unknown';
    }
}

async function readStatus(
    run: RunCommand,
    executable: string,
    command: SignInCommand,
): Promise<AgentSignInStatus> {
    return command.parse(
        await run(
            executable,
            command.arguments_,
            command.timeoutMs ?? SIGN_IN_TIMEOUT_MS,
            command.env,
        ),
    );
}

interface AgentSignInReadOptions {
    /**
     * Ignore any cached answer and wait (within the first-read budget) for a fresh command.
     */
    refresh?: boolean;
}

export interface AgentSignInProbe {
    read(
        provider: AgentProvider,
        executable: string,
        options?: AgentSignInReadOptions,
    ): Promise<AgentSignInStatus>;
}

interface CachedSignIn {
    at: number;
    /**
     * True while the command runs, so a stale read does not start a second one.
     */
    inFlight: boolean;
    /**
     * Started by an explicit `refresh` read, so a later refresh may join it instead of starting another command.
     */
    isRefresh: boolean;
    /**
     * The command in flight or finished; never rejects.
     */
    pending: Promise<AgentSignInStatus>;
    /**
     * The last definite or unknown answer once the command finished, kept so a stale read can return it immediately.
     */
    settled?: AgentSignInStatus;
}

/**
 * Reads each provider's sign-in status from its CLI on demand, never on the startup path, and never makes a repeat
 * caller wait for it: a cached answer is returned at once, a stale one is refreshed in the background, and only the
 * very first read (or an explicit `refresh`) waits, for at most {@link SIGN_IN_FIRST_READ_BUDGET_MS}. Concurrent asks
 * for the same executable share one command.
 */
export function createAgentSignInProbe(
    options: {
        firstReadBudgetMs?: number;
        isFakeAgents?: () => boolean;
        now?: () => number;
        run?: RunCommand;
    } = {},
): AgentSignInProbe {
    const isFakeAgents = options.isFakeAgents ?? (() => readE2EAgentPolicy()?.mode === 'fake');
    const now = options.now ?? Date.now;
    const run = options.run ?? runStatusCommand;
    const budgetMs = options.firstReadBudgetMs ?? SIGN_IN_FIRST_READ_BUDGET_MS;
    const answers = new Map<string, CachedSignIn>();

    /**
     * Starts a command for the key, carrying the previous answer along so reads during a refresh still answer at once.
     */
    function start(
        key: string,
        executable: string,
        command: SignInCommand,
        isRefresh: boolean,
    ): CachedSignIn {
        const entry: CachedSignIn = {
            at: now(),
            inFlight: true,
            isRefresh,
            pending: Promise.resolve('unknown'),
            settled: answers.get(key)?.settled,
        };
        entry.pending = (async () => {
            let status: AgentSignInStatus;
            try {
                status = await readStatus(run, executable, command);
            } catch {
                status = 'unknown';
            }
            entry.settled = status;
            entry.inFlight = false;
            return status;
        })();
        answers.set(key, entry);
        return entry;
    }

    function withinBudget(pending: Promise<AgentSignInStatus>): Promise<AgentSignInStatus> {
        return new Promise((resolve) => {
            const timer = setTimeout(() => resolve('unknown'), budgetMs);
            void pending.then((status) => {
                clearTimeout(timer);
                resolve(status);
            });
        });
    }

    return {
        read(provider, executable, readOptions) {
            const command = SIGN_IN_COMMANDS[provider];
            if (!command) return Promise.resolve('unknown');
            if (isFakeAgents()) return readE2ESignInStatus(executable);
            const key = `${provider}:${executable}`;
            const cached = answers.get(key);
            if (!cached) return withinBudget(start(key, executable, command, false).pending);
            if (readOptions?.refresh === true) {
                // Join only a command an earlier explicit refresh started: a background revalidation may predate the
                // sign-in the user just finished, and its answer would hide it until the next stale read.
                const entry =
                    cached.inFlight && cached.isRefresh
                        ? cached
                        : start(key, executable, command, true);
                return withinBudget(entry.pending);
            }
            // Nothing to answer from yet: the very first command is still running.
            if (cached.settled === undefined) return withinBudget(cached.pending);
            const freshMs =
                cached.settled === 'unknown' ? SIGN_IN_UNKNOWN_FRESH_MS : SIGN_IN_FRESH_MS;
            if (!cached.inFlight && now() - cached.at >= freshMs)
                start(key, executable, command, false);
            return Promise.resolve(cached.settled);
        },
    };
}
