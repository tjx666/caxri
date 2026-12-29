#!/usr/bin/env bun

import { execFile } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import type { ShellToken } from './shell-command';
import {
    commandExecutableIndex,
    executableBasename,
    executableSegments,
    withoutRedirections,
} from './shell-command';

interface CommandEvaluationInput {
    acceptanceRuntimeExists: boolean;
    command: string;
    cwd: string;
    /**
     * The `<primary>-worktrees` directory `switch-worktree plan` places checkouts in, or `undefined` when unknown.
     */
    managedWorktreeParent?: string;
    projectRoot?: string;
}

interface GuardAction {
    reason: string;
    ruleId: string;
}

type UnknownRecord = Record<string, unknown>;

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const ACCEPTANCE_RUNTIME_PATH = '.records/acceptance/runtime.json';
const HOOK_SELF_TEST_COMMAND = 'caxri-acceptance-hook-self-test';
const MANAGED_WORKTREE_ID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const execFileAsync = promisify(execFile);

const asRecord = (value: unknown): UnknownRecord =>
    typeof value === 'object' && value !== null ? (value as UnknownRecord) : {};

const commandText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

interface AgentBrowserInvocation {
    hasCdp: boolean;
    hasPinTab: boolean;
    subcommand: string | null;
}

const AGENT_BROWSER_OPTIONS_WITH_VALUE = new Set([
    '--action-policy',
    '--allowed-domains',
    '--args',
    '--ca-cert',
    '--cdp',
    '--color-scheme',
    '--config',
    '--confirm-actions',
    '--device',
    '--download-path',
    '--enable',
    '--engine',
    '--executable-path',
    '--extension',
    '--headers',
    '--idle-timeout',
    '--init-script',
    '--max-output',
    '--model',
    '--namespace',
    '--profile',
    '--provider',
    '--proxy',
    '--proxy-bypass',
    '--restore-check-fn',
    '--restore-check-text',
    '--restore-check-url',
    '--restore-save',
    '--screenshot-dir',
    '--screenshot-format',
    '--screenshot-quality',
    '--session',
    '--session-name',
    '--state',
    '--user-agent',
    '-p',
]);

const parseAgentBrowserInvocation = (tokens: ShellToken[]): AgentBrowserInvocation | null => {
    const words = withoutRedirections(tokens);
    const executableIndex = commandExecutableIndex(words);
    if (executableIndex === null) return null;
    const executable = words[executableIndex];
    if (!executable || (executable !== 'agent-browser' && !executable.endsWith('/agent-browser'))) {
        return null;
    }

    const arguments_ = words.slice(executableIndex + 1);
    const hasCdp = arguments_.some(
        (argument) => argument === '--cdp' || argument.startsWith('--cdp='),
    );
    const hasPinTab = arguments_.some(
        (argument) => argument === '--pin-tab' || argument.startsWith('--pin-tab='),
    );
    let subcommand: string | null = null;
    for (let index = 0; index < arguments_.length; index += 1) {
        const argument = arguments_[index];
        if (argument === '--') {
            subcommand = arguments_[index + 1] ?? null;
            break;
        }
        if (!argument.startsWith('-')) {
            subcommand = argument;
            break;
        }
        const optionName = argument.split('=', 1)[0];
        const isOptionConsumesNext =
            !argument.includes('=') &&
            (AGENT_BROWSER_OPTIONS_WITH_VALUE.has(optionName) ||
                (optionName === '--restore' &&
                    !arguments_[index + 1]?.startsWith('-') &&
                    arguments_[index + 1] !== 'screenshot') ||
                /^(?:true|false)$/u.test(arguments_[index + 1] ?? ''));
        if (isOptionConsumesNext) index += 1;
    }
    return { hasCdp, hasPinTab, subcommand };
};

const agentBrowserInvocations = (command: string): AgentBrowserInvocation[] =>
    executableSegments(command)
        .map(parseAgentBrowserInvocation)
        .filter((invocation): invocation is AgentBrowserInvocation => invocation !== null);

const GIT_GLOBAL_OPTIONS_WITH_VALUE = new Set([
    '--config-env',
    '--exec-path',
    '--git-dir',
    '--namespace',
    '--work-tree',
    '-C',
    '-c',
]);

const GIT_WORKTREE_ADD_OPTIONS_WITH_VALUE = new Set(['-B', '-b', '--reason']);

interface GitWorktreeAdd {
    /**
     * The checkout path resolved against the command's directory, or `undefined` when the command names none.
     */
    path: string | undefined;
}

const parseGitWorktreeAdd = (tokens: ShellToken[], cwd: string): GitWorktreeAdd | null => {
    const words = withoutRedirections(tokens);
    const executableIndex = commandExecutableIndex(words);
    if (executableIndex === null || executableBasename(words[executableIndex]) !== 'git')
        return null;
    let directory = cwd;
    let index = executableIndex + 1;
    while (words[index]?.startsWith('-')) {
        const option = words[index];
        if (option === '-C' && index + 1 < words.length)
            directory = path.resolve(directory, words[index + 1]);
        index += !option.includes('=') && GIT_GLOBAL_OPTIONS_WITH_VALUE.has(option) ? 2 : 1;
    }
    if (words[index] !== 'worktree' || words[index + 1] !== 'add') return null;
    index += 2;
    while (index < words.length && words[index].startsWith('-')) {
        const option = words[index];
        index += 1;
        if (option === '--') break;
        if (!option.includes('=') && GIT_WORKTREE_ADD_OPTIONS_WITH_VALUE.has(option)) index += 1;
    }
    return { path: index < words.length ? path.resolve(directory, words[index]) : undefined };
};

/**
 * Where `switch-worktree plan` puts checkouts: a sibling of the primary checkout named `<primary>-worktrees`.
 */
const resolveManagedWorktreeParent = async (cwd: string): Promise<string | undefined> => {
    try {
        const { stdout } = await execFileAsync(
            'git',
            ['rev-parse', '--path-format=absolute', '--git-common-dir'],
            { cwd, encoding: 'utf8' },
        );
        const commonDirectory = stdout.trim();
        const primaryRoot = path.dirname(commonDirectory);
        return path.join(path.dirname(primaryRoot), `${path.basename(primaryRoot)}-worktrees`);
    } catch {
        return undefined;
    }
};

const requiresAcceptanceRuntimeOwnership = (command: string): boolean =>
    agentBrowserInvocations(command).some(
        ({ hasPinTab, subcommand }) => hasPinTab || subcommand === 'screenshot',
    );

const isWithinDirectory = (target: string, root: string): boolean => {
    const relative = path.relative(path.resolve(root), path.resolve(target));
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..');
};

const WORKTREES_SUFFIX = '-worktrees';

const inferredPrimaryRoot = (projectRoot: string): string => {
    const resolved = path.resolve(projectRoot);
    const parent = path.dirname(resolved);
    const parentName = path.basename(parent);
    return parentName.endsWith(WORKTREES_SUFFIX)
        ? path.join(path.dirname(parent), parentName.slice(0, -WORKTREES_SUFFIX.length))
        : resolved;
};

const inferredManagedWorktreeParent = (projectRoot: string): string => {
    const resolved = path.resolve(projectRoot);
    const parent = path.dirname(resolved);
    return path.basename(parent).endsWith(WORKTREES_SUFFIX)
        ? parent
        : path.join(parent, `${path.basename(resolved)}${WORKTREES_SUFFIX}`);
};

const isWithinProject = (
    cwd: string,
    projectRoot: string,
    managedWorktreeParent?: string,
): boolean =>
    isWithinDirectory(cwd, projectRoot) ||
    isWithinDirectory(cwd, inferredPrimaryRoot(projectRoot)) ||
    isWithinDirectory(cwd, managedWorktreeParent ?? inferredManagedWorktreeParent(projectRoot));

// eslint-disable-next-line unicorn/no-exports-in-scripts -- Exported for runtime-ownership regression tests.
export const resolveOwningCheckoutRoot = (
    cwd: string,
    projectRoot = PROJECT_ROOT,
    managedWorktreeParent?: string,
): string => {
    const resolvedCwd = path.resolve(cwd);
    const worktreeParent = path.resolve(
        managedWorktreeParent ?? inferredManagedWorktreeParent(projectRoot),
    );
    if (resolvedCwd !== worktreeParent && isWithinDirectory(resolvedCwd, worktreeParent)) {
        const checkoutName = path.relative(worktreeParent, resolvedCwd).split(path.sep)[0];
        if (checkoutName) return path.join(worktreeParent, checkoutName);
    }
    const primaryRoot = inferredPrimaryRoot(projectRoot);
    if (isWithinDirectory(resolvedCwd, primaryRoot)) return primaryRoot;
    return path.resolve(projectRoot);
};

const isAntigravityPayload = (payload: UnknownRecord): boolean =>
    typeof payload.toolCall === 'object' && payload.toolCall !== null;

const toolNameFor = (payload: UnknownRecord): string => {
    if (isAntigravityPayload(payload)) {
        const name = asRecord(payload.toolCall).name;
        return typeof name === 'string' ? name : '';
    }
    const name = payload.tool_name ?? payload.toolName;
    return typeof name === 'string' ? name : '';
};

const toolInputFor = (payload: UnknownRecord): UnknownRecord =>
    asRecord(
        isAntigravityPayload(payload)
            ? asRecord(payload.toolCall).args
            : (payload.tool_input ?? payload.toolInput),
    );

// eslint-disable-next-line unicorn/no-exports-in-scripts -- Exported for focused hook-policy regression tests.
export const resolveCommandCwd = (value: unknown): string => {
    const payload = asRecord(value);
    const toolInput = toolInputFor(payload);
    const sessionCwd = typeof payload.cwd === 'string' ? payload.cwd : process.cwd();
    const requested =
        toolInput.workdir ?? toolInput.cwd ?? toolInput.Cwd ?? toolInput.working_directory;
    return typeof requested === 'string'
        ? path.resolve(sessionCwd, requested)
        : path.resolve(sessionCwd);
};

/**
 * Verifies that Claude Code's `EnterWorktree` points at an existing checkout created and initialized through
 * `switch-worktree` (`<primary>-worktrees/<checkout>` sharing `--git-common-dir` and holding a valid
 * `caxri-worktree-id`), rather than creating an unmanaged `.claude/worktrees` directory without dependencies or an
 * isolated profile.
 */
// eslint-disable-next-line unicorn/no-exports-in-scripts -- Exported for focused hook-policy regression tests.
export const isManagedEnterWorktreeTarget = async (
    sessionCwd: string,
    requestedTarget: unknown,
): Promise<boolean> => {
    if (typeof requestedTarget !== 'string' || requestedTarget.trim().length === 0) return false;
    try {
        const targetRealpath = await realpath(path.resolve(sessionCwd, requestedTarget.trim()));
        const [{ stdout: sessionCommonOutput }, { stdout: targetGitOutput }] = await Promise.all([
            execFileAsync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
                cwd: sessionCwd,
                encoding: 'utf8',
            }),
            execFileAsync(
                'git',
                [
                    'rev-parse',
                    '--path-format=absolute',
                    '--show-toplevel',
                    '--git-common-dir',
                    '--git-path',
                    'caxri-worktree-id',
                ],
                { cwd: targetRealpath, encoding: 'utf8' },
            ),
        ]);
        const [toplevelRaw, targetCommonRaw, identityPath] = targetGitOutput
            .trim()
            .split(/\r?\n/u, 3);
        if (!toplevelRaw || !targetCommonRaw || !identityPath) return false;
        const sessionCommonDirectory = await realpath(sessionCommonOutput.trim());
        const primaryRoot = path.dirname(sessionCommonDirectory);
        const managedParent = await realpath(
            path.join(path.dirname(primaryRoot), `${path.basename(primaryRoot)}-worktrees`),
        );
        if (path.dirname(targetRealpath) !== managedParent) return false;
        const [targetToplevel, targetCommonDirectory, identityRaw] = await Promise.all([
            realpath(toplevelRaw),
            realpath(targetCommonRaw),
            readFile(identityPath, 'utf8'),
        ]);
        return (
            targetToplevel === targetRealpath &&
            targetCommonDirectory === sessionCommonDirectory &&
            MANAGED_WORKTREE_ID_PATTERN.test(identityRaw.trim())
        );
    } catch {
        return false;
    }
};

// eslint-disable-next-line unicorn/no-exports-in-scripts -- Exported for focused hook-policy regression tests.
export const evaluateCaxriAcceptanceCommand = ({
    acceptanceRuntimeExists,
    command,
    cwd,
    managedWorktreeParent,
    projectRoot = PROJECT_ROOT,
}: CommandEvaluationInput): GuardAction | null => {
    if (!isWithinProject(cwd, projectRoot, managedWorktreeParent)) return null;
    const browserInvocations = agentBrowserInvocations(command);

    if (command === HOOK_SELF_TEST_COMMAND) {
        return {
            ruleId: HOOK_SELF_TEST_COMMAND,
            reason: 'The Caxri project PreToolUse hook is active.',
        };
    }

    /**
     * `switch-worktree plan` prints a `git worktree add` the Agent runs as its own command, because that literal
     * command is how Caxri attributes a new worktree to the Agent Session. Only that planned shape passes: a checkout
     * directly inside the managed worktree directory, which `create` then gives dependencies and a profile.
     */
    const worktreeAdds = executableSegments(command)
        .map((tokens) => parseGitWorktreeAdd(tokens, cwd))
        .filter((add): add is GitWorktreeAdd => add !== null);
    if (worktreeAdds.length > 0) {
        const isPlanned = ({ path: target }: GitWorktreeAdd): boolean =>
            managedWorktreeParent !== undefined &&
            target !== undefined &&
            path.dirname(target) === managedWorktreeParent;
        if (!worktreeAdds.every(isPlanned)) {
            return {
                ruleId: 'caxri-raw-worktree-add',
                reason: 'A git worktree add outside the managed worktree directory gets no dependencies or isolated profile, so project hooks, lint, and tests fail in that checkout. Run bun run .agents/skills/switch-worktree/scripts/switch-worktree.ts plan <branch>, run the git worktree add it prints as its own command, then its create follow-up.',
            };
        }
    }

    if (
        acceptanceRuntimeExists &&
        browserInvocations.some(({ hasCdp, hasPinTab }) => hasCdp && hasPinTab)
    ) {
        return {
            ruleId: 'caxri-acceptance-pin-tab',
            reason: 'Electron raw CDP does not support the Target.createTarget call used by --pin-tab. Use a unique --session with --no-pin-tab and the owned --cdp port.',
        };
    }

    if (
        acceptanceRuntimeExists &&
        browserInvocations.some(({ subcommand }) => subcommand === 'screenshot')
    ) {
        return {
            ruleId: 'caxri-acceptance-raw-screenshot',
            reason: 'Raw agent-browser screenshot arguments are ambiguous between selector and path. Use bun run .agents/skills/acceptance/scripts/capture-renderer.ts screenshot --output <path>.',
        };
    }

    return null;
};

const serializeAllow = (isAntigravity: boolean): string => (isAntigravity ? '{}' : '');

const serializeDeny = ({ reason, ruleId }: GuardAction, isAntigravity: boolean): string =>
    isAntigravity
        ? JSON.stringify({
              decision: 'deny',
              reason: `${reason} Rule: ${ruleId}.`,
          })
        : JSON.stringify({
              hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: 'deny',
                  permissionDecisionReason: `${reason} Rule: ${ruleId}.`,
              },
          });

const readStdin = (): Promise<string> => text(process.stdin);

// eslint-disable-next-line unicorn/no-exports-in-scripts -- Exported for runtime-ownership regression tests.
export const isOwnedAcceptanceRuntime = async (
    runtimePath = path.join(PROJECT_ROOT, ACCEPTANCE_RUNTIME_PATH),
): Promise<boolean> => {
    let receipt: string;
    try {
        receipt = await readFile(runtimePath, 'utf8');
    } catch (error: unknown) {
        // Only a missing receipt proves no runtime; any other read failure leaves ownership unknown.
        return !(error instanceof Error && 'code' in error && error.code === 'ENOENT');
    }
    /**
     * `runtime-state` needs installed workspace dependencies, so it loads only once a receipt exists. A checkout
     * without `node_modules` cannot run Acceptance and has no receipt; loading it eagerly there failed every Bash call.
     * A failed load with a receipt present rejects, which `runPreToolUse` treats as unknown ownership.
     */
    const { isOwnedRuntime, runtimeStateSchema } = await import('./runtime-state');
    try {
        const parsed = runtimeStateSchema.safeParse(JSON.parse(receipt) as unknown);
        return parsed.success ? await isOwnedRuntime(parsed.data) : false;
    } catch (error: unknown) {
        /**
         * A validated runtime receipt whose process identity cannot be probed is not evidence that the runtime ended.
         * Treat unknown ownership as active so the narrow unsafe-command guards fail closed.
         */
        return !(error instanceof SyntaxError);
    }
};

// eslint-disable-next-line unicorn/no-exports-in-scripts -- Exported for hook input/output regression tests.
export const runPreToolUse = async (
    value: unknown,
    hasOwnedAcceptanceRuntime: (
        runtimePath?: string,
    ) => Promise<boolean> = isOwnedAcceptanceRuntime,
): Promise<string> => {
    const payload = asRecord(value);
    const isAntigravity = isAntigravityPayload(payload);
    const eventName = payload.hook_event_name ?? payload.hookEventName;
    if (eventName !== 'PreToolUse') return serializeAllow(isAntigravity);
    const toolName = toolNameFor(payload);
    const toolInput = toolInputFor(payload);
    const sessionCwd =
        typeof payload.cwd === 'string' ? path.resolve(payload.cwd) : path.resolve(process.cwd());

    if (toolName === 'Agent') {
        if (isWithinProject(sessionCwd, PROJECT_ROOT) && toolInput.isolation === 'worktree') {
            return serializeDeny(
                {
                    ruleId: 'caxri-unmanaged-agent-worktree',
                    reason: 'Claude Code Agent isolation "worktree" creates an unmanaged .claude/worktrees checkout with no dependencies or isolated profile. Run subagents in the current checkout or create a managed checkout with switch-worktree.',
                },
                isAntigravity,
            );
        }
        return serializeAllow(isAntigravity);
    }

    if (toolName === 'EnterWorktree') {
        if (
            isWithinProject(sessionCwd, PROJECT_ROOT) &&
            !(await isManagedEnterWorktreeTarget(sessionCwd, toolInput.path))
        ) {
            return serializeDeny(
                {
                    ruleId: 'caxri-unmanaged-enter-worktree',
                    reason: 'EnterWorktree without an initialized switch-worktree checkout creates an unmanaged .claude/worktrees directory with no dependencies or isolated profile. Run bun run .agents/skills/switch-worktree/scripts/switch-worktree.ts plan <branch>, run its printed git worktree add and create commands, then call EnterWorktree with path set to that managed checkout.',
                },
                isAntigravity,
            );
        }
        return serializeAllow(isAntigravity);
    }

    if (isAntigravity && toolName !== '' && toolName !== 'run_command') {
        return serializeAllow(true);
    }

    const command = commandText(toolInput.CommandLine ?? toolInput.command ?? toolInput.cmd);
    if (!command) return serializeAllow(isAntigravity);
    const cwd = resolveCommandCwd(payload);
    // Only a `git worktree add` consults the managed directory, so other commands skip spawning Git.
    const managedWorktreeParent = command.includes('worktree')
        ? await resolveManagedWorktreeParent(cwd)
        : undefined;
    const unconditionalAction = evaluateCaxriAcceptanceCommand({
        acceptanceRuntimeExists: false,
        command,
        cwd,
        managedWorktreeParent,
    });
    if (unconditionalAction) return serializeDeny(unconditionalAction, isAntigravity);
    if (
        !isWithinProject(cwd, PROJECT_ROOT, managedWorktreeParent) ||
        !requiresAcceptanceRuntimeOwnership(command)
    ) {
        return serializeAllow(isAntigravity);
    }
    const owningCheckoutRoot = resolveOwningCheckoutRoot(cwd, PROJECT_ROOT, managedWorktreeParent);
    const runtimePath = path.join(owningCheckoutRoot, ACCEPTANCE_RUNTIME_PATH);
    let hasAcceptanceRuntime = true;
    try {
        hasAcceptanceRuntime = await hasOwnedAcceptanceRuntime(runtimePath);
    } catch {
        // The guarded command must not become allowed merely because the ownership probe failed.
    }
    const action = evaluateCaxriAcceptanceCommand({
        acceptanceRuntimeExists: hasAcceptanceRuntime,
        command,
        cwd,
        managedWorktreeParent,
    });
    return action ? serializeDeny(action, isAntigravity) : serializeAllow(isAntigravity);
};

if (import.meta.main) {
    try {
        const input = await readStdin();
        if (input.trim()) process.stdout.write(await runPreToolUse(JSON.parse(input) as unknown));
    } catch (error: unknown) {
        process.exitCode = 1;
        process.stderr.write(
            `Caxri PreToolUse hook failed: ${error instanceof Error ? error.message : String(error)}\n`,
        );
    }
}
