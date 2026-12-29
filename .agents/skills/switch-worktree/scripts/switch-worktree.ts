#!/usr/bin/env bun

import { isAbsolute } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { acquireDesktopLease, releaseDesktopLease } from './desktop-lease';
import { CommandError, runInherited } from './process';
import {
    createWorktree,
    developmentWorktree,
    doctorWorktree,
    listWorktreeStatus,
    removeWorktree,
    stopWorktree,
    switchWorktree,
} from './worktree';
import { installWorktreeDependencies } from './worktree-install';
import { listOrphanedProcesses } from './worktree-orphans';
import { planWorktree } from './worktree-plan';
import { pruneOrphanProfiles } from './worktree-profile-prune';
import { reuseWorktree } from './worktree-reuse';

/**
 * Upper bound for `desktop --wait`, matching `check --e2e-wait`.
 */
const MAX_DESKTOP_WAIT_SECONDS = 1800;

const USAGE = `Usage: switch-worktree <command> [options]

Commands:
  plan <branch> [--base <ref>]         Print the git worktree add to run as its own command
  create <branch>                      Adopt that checkout: identity, profile, and ni
  switch <branch|path>                 Resolve or repair an existing checkout
  reuse <branch|path> <new-branch>     Start a new branch from origin/main in a clean, merged checkout
  list                                 Inspect every associated checkout
  doctor [branch|path]                 Diagnose one checkout (default: current)
  dev [--user-data-dir <path>]         Start Caxri with this checkout's isolated profile
  stop                                 Stop only the processes this checkout started
  orphans                              Report unsupervised dev processes in every checkout
  remove <branch|path> [--preserve-profile]
                                       Safely remove a checkout and its profile; preserve its branch
  prune-profiles [--apply]             Preview or delete profiles with no registered worktree
  desktop --label <name> [--wait <seconds>] -- <command>
                                       Hold the repository-wide desktop lease

Options:
  --antigravity-hook                   Emit Antigravity SessionStart hook JSON for orphans
  --apply                              Apply prune-profiles deletion (default: preview)
  --preserve-profile                   Keep a removed worktree's isolated profile
  --user-data-dir <path>               Run dev against this absolute throwaway profile instead
  --wait <seconds>                     Let desktop wait up to this long (1-${MAX_DESKTOP_WAIT_SECONDS}) for a busy lease
  --json                               Emit stable JSON for command results
  --help                               Show this message`;

interface ParsedArguments {
    antigravityHook: boolean;
    apply: boolean;
    base?: string;
    command?: string;
    json: boolean;
    label?: string;
    operands: string[];
    preserveProfile: boolean;
    trailing: string[];
    userDataDirectory?: string;
    waitSeconds?: number;
}

/**
 * Apply one parsed token to `result`, returning the index of the last token consumed. `--base`, `--label`, and
 * `--user-data-dir` consume the following token as their value, advancing the index by one.
 */
function applyToken(
    value: string,
    regular: string[],
    index: number,
    result: ParsedArguments,
): number {
    switch (value) {
        case '--antigravity-hook': {
            result.antigravityHook = true;
            return index;
        }
        case '--apply': {
            result.apply = true;
            return index;
        }
        case '--json': {
            result.json = true;
            return index;
        }
        case '--clean-profile':
            throw new CommandError(
                'Unknown option: --clean-profile (profile cleanup is now the default)',
                2,
            );
        case '--preserve-profile': {
            result.preserveProfile = true;
            return index;
        }
        case '--wait': {
            const option = regular[index + 1];
            const seconds = Number(option);
            if (
                !option ||
                !Number.isSafeInteger(seconds) ||
                seconds < 1 ||
                seconds > MAX_DESKTOP_WAIT_SECONDS
            )
                throw new CommandError(
                    `--wait requires whole seconds from 1 to ${MAX_DESKTOP_WAIT_SECONDS}`,
                    2,
                );
            result.waitSeconds = seconds;
            return index + 1;
        }
        case '--base':
        case '--label':
        case '--user-data-dir': {
            const nextIndex = index + 1;
            const option = regular[nextIndex];
            if (!option || option.startsWith('--')) {
                throw new CommandError(`${value} requires a value`, 2);
            }
            if (value === '--base') result.base = option;
            else if (value === '--label') result.label = option;
            else if (isAbsolute(option)) result.userDataDirectory = option;
            else throw new CommandError('--user-data-dir requires an absolute path', 2);
            return nextIndex;
        }
        case '--help':
        case '-h': {
            throw new CommandError(USAGE, 0);
        }
        default: {
            if (value.startsWith('-')) {
                throw new CommandError(`Unknown option: ${value}\n\n${USAGE}`, 2);
            }
            result.operands.push(value);
            return index;
        }
    }
}

function parseArguments(argv: string[]): ParsedArguments {
    const separator = argv.indexOf('--');
    const regular = separator === -1 ? argv : argv.slice(0, separator);
    const result: ParsedArguments = {
        antigravityHook: false,
        apply: false,
        command: regular.shift(),
        json: false,
        operands: [],
        preserveProfile: false,
        trailing: separator === -1 ? [] : argv.slice(separator + 1),
    };
    for (let index = 0; index < regular.length; index += 1) {
        index = applyToken(regular[index], regular, index, result);
    }
    return result;
}

function oneOperand(arguments_: ParsedArguments, isOptional = false): string | undefined {
    if (arguments_.operands.length > 1 || (!isOptional && arguments_.operands.length !== 1)) {
        throw new CommandError('Expected exactly one branch or path', 2);
    }
    return arguments_.operands[0];
}

/**
 * POSIX single-quoting for a printed command, so a path with spaces survives being pasted into a shell.
 */
function shellQuote(argument: string): string {
    return /^[\w./@:=-]+$/u.test(argument)
        ? argument
        : `'${argument.replaceAll("'", String.raw`'\''`)}'`;
}

/**
 * The planning checkout's own script, because an older branch may hold a copy of this skill that predates `create`
 * adopting a checkout.
 */
const SCRIPT_PATH = fileURLToPath(import.meta.url);

function print(value: unknown, isJson: boolean): void {
    if (isJson) console.log(JSON.stringify(value, null, 2));
    else if (typeof value === 'string') console.log(value);
    else console.log(JSON.stringify(value, null, 2));
}

/**
 * Ignore a run that lost its parent moments ago, such as a launcher that is still restarting.
 */
const ORPHAN_MIN_AGE_MS = 10 * 60 * 1000;
const ORPHAN_COMMAND_PREVIEW = 160;

/**
 * Plain text because SessionStart hooks in Claude Code and Codex inject stdout into the agent's context. Silence means
 * nothing to report, so a clean machine adds no context at all.
 */
function formatOrphans(orphans: Awaited<ReturnType<typeof listOrphanedProcesses>>): string {
    const lines = orphans.map(({ branch, command, pid, startedAt, worktreePath }) => {
        const relativeCommand = command.replaceAll(`${worktreePath}/`, './');
        const preview =
            relativeCommand.length > ORPHAN_COMMAND_PREVIEW
                ? `${relativeCommand.slice(0, ORPHAN_COMMAND_PREVIEW)}…`
                : relativeCommand;
        return `- ${branch ?? worktreePath} (${worktreePath}): PID ${pid}${startedAt ? ` since ${startedAt}` : ''}: ${preview}`;
    });
    return [
        'Caxri worktree processes are running with no live dev launcher. They may belong to a sibling session, so tell the user instead of stopping them unprompted:',
        ...lines,
        'To stop them, run `bun run .agents/skills/switch-worktree/scripts/switch-worktree.ts stop` inside the owning worktree.',
    ].join('\n');
}

// eslint-disable-next-line unicorn/no-exports-in-scripts -- imported by scripts/__tests__/e2e-worker-isolation.test.ts
export function desktopCommandEnvironment(
    environment: NodeJS.ProcessEnv,
    coordinatorToken: string,
): NodeJS.ProcessEnv {
    return { ...environment, CAXRI_DESKTOP_COORDINATOR_TOKEN: coordinatorToken };
}

async function runDesktop(arguments_: ParsedArguments): Promise<void> {
    if (!arguments_.label) throw new CommandError('desktop requires --label <name>', 2);
    if (arguments_.trailing.length === 0)
        throw new CommandError('desktop requires -- <command>', 2);
    const lease = await acquireDesktopLease(process.cwd(), arguments_.label, process.pid, {
        waitMs: (arguments_.waitSeconds ?? 0) * 1000,
    });
    if (arguments_.json) {
        print(
            {
                event: 'desktop-acquired',
                lease: {
                    acquiredAt: lease.acquiredAt,
                    label: lease.label,
                    pid: lease.pid,
                    worktreeId: lease.worktreeId,
                    worktreePath: lease.worktreePath,
                },
            },
            true,
        );
    }
    try {
        const exitCode = await runInherited(arguments_.trailing[0], arguments_.trailing.slice(1), {
            cwd: process.cwd(),
            env: desktopCommandEnvironment(process.env, lease.token),
            stdoutToStderr: arguments_.json,
        });
        if (exitCode !== 0)
            throw new CommandError(`Desktop command exited with ${exitCode}`, exitCode);
    } finally {
        await releaseDesktopLease(lease);
    }
}

// This CLI entry point is exported (despite unicorn/no-exports-in-scripts) so
// switch-worktree.test.ts can drive full commands in-process without spawning a subprocess.
// eslint-disable-next-line unicorn/no-exports-in-scripts -- consumed by switch-worktree.test.ts
export async function runCli(argv: string[]): Promise<void> {
    if (argv.length === 0) {
        console.log(USAGE);
        return;
    }
    const arguments_ = parseArguments(argv);
    if (arguments_.antigravityHook && arguments_.command !== 'orphans') {
        throw new CommandError('--antigravity-hook is only supported by orphans', 2);
    }
    if (arguments_.antigravityHook && arguments_.json) {
        throw new CommandError('--antigravity-hook cannot be combined with --json', 2);
    }
    switch (arguments_.command) {
        case 'plan': {
            const plan = await planWorktree({
                base: arguments_.base,
                branch: oneOperand(arguments_)!,
                cwd: process.cwd(),
            });
            const followUp = ['bun', 'run', SCRIPT_PATH, 'create', plan.branch];
            if (arguments_.json) {
                print({ ...plan, event: 'worktree-planned', followUp }, true);
                return;
            }
            const lines = [
                ...(plan.command ? [plan.command.map(shellQuote).join(' ')] : []),
                followUp.map(shellQuote).join(' '),
            ];
            print(lines.join('\n'), false);
            return;
        }
        case 'create': {
            if (arguments_.base)
                throw new CommandError('create does not accept --base; pass it to plan', 2);
            const branch = oneOperand(arguments_);
            const result = await createWorktree({
                branch: branch!,
                cwd: process.cwd(),
                install: arguments_.json
                    ? (path) => installWorktreeDependencies(path, true)
                    : undefined,
            });
            print(arguments_.json ? result : result.path, arguments_.json);
            return;
        }
        case 'switch': {
            const result = await switchWorktree(
                process.cwd(),
                oneOperand(arguments_)!,
                arguments_.json ? (path) => installWorktreeDependencies(path, true) : undefined,
            );
            print(arguments_.json ? result : result.path, arguments_.json);
            return;
        }
        case 'reuse': {
            if (arguments_.operands.length !== 2)
                throw new CommandError('reuse expects <branch|path> <new-branch>', 2);
            const [target, branch] = arguments_.operands;
            const result = await reuseWorktree({
                branch,
                cwd: process.cwd(),
                install: arguments_.json
                    ? (path) => installWorktreeDependencies(path, true)
                    : undefined,
                target,
            });
            print(arguments_.json ? result : result.path, arguments_.json);
            return;
        }
        case 'list': {
            if (arguments_.operands.length > 0)
                throw new CommandError('list does not accept a target', 2);
            print(await listWorktreeStatus(process.cwd()), arguments_.json);
            return;
        }
        case 'doctor': {
            const result = await doctorWorktree(process.cwd(), oneOperand(arguments_, true));
            print(result, arguments_.json);
            if (!result.valid) throw new CommandError('Worktree doctor found blocking errors');
            return;
        }
        case 'dev': {
            if (arguments_.operands.length > 0)
                throw new CommandError('dev does not accept a target', 2);
            if (arguments_.json) print({ event: 'starting-dev', worktree: process.cwd() }, true);
            const exitCode = await developmentWorktree(process.cwd(), {
                onLaunch: (info) => {
                    // The only chance to report this run's CDP port: `developmentWorktree` does not
                    // resolve until the long-running child process exits. See issue caxri#1016.
                    print(
                        arguments_.json
                            ? {
                                  cdpPort: info.cdpPort,
                                  event: 'dev-launched',
                                  profile: info.profile,
                                  worktree: process.cwd(),
                                  worktreeId: info.worktreeId,
                              }
                            : `CDP port ${info.cdpPort} for this worktree (profile ${info.profile})`,
                        arguments_.json,
                    );
                },
                stdoutToStderr: arguments_.json,
                userDataDirectory: arguments_.userDataDirectory,
            });
            if (exitCode !== 0)
                throw new CommandError(`Development launcher exited with ${exitCode}`, exitCode);
            return;
        }
        case 'stop': {
            if (arguments_.operands.length > 0)
                throw new CommandError('stop does not accept a target', 2);
            const result = await stopWorktree(process.cwd());
            if (result.survivors.length > 0) {
                if (arguments_.json) print(result, true);
                /**
                 * A survivor with a closed reason never received or acted on the signal (an identity race or a refused
                 * `process.kill`); one without a reason was signaled successfully and simply had not exited within the
                 * bounded wait. Both need a manual per-PID check, but the reason narrows where to look first instead of
                 * leaving every survivor equally unexplained.
                 *
                 * @see https://github.com/tjx666/caxri/issues/1179
                 */
                throw new CommandError(
                    `Still running after SIGKILL: ${result.survivors
                        .map(({ closedReason, pid }) =>
                            closedReason ? `${pid} (${closedReason})` : `${pid} (exit delay)`,
                        )
                        .join(', ')}`,
                );
            }
            print(
                arguments_.json
                    ? result
                    : result.stopped.length === 0
                      ? 'No processes owned by this checkout are running'
                      : `Stopped ${result.stopped.length} process(es) owned by this checkout`,
                arguments_.json,
            );
            return;
        }
        case 'orphans': {
            if (arguments_.operands.length > 0)
                throw new CommandError('orphans does not accept a target', 2);
            const orphans = await listOrphanedProcesses(process.cwd(), {
                minAgeMs: ORPHAN_MIN_AGE_MS,
            });
            if (arguments_.antigravityHook) {
                console.log(
                    JSON.stringify(
                        orphans.length > 0
                            ? {
                                  injectSteps: [
                                      {
                                          systemMessage: {
                                              systemMessage: formatOrphans(orphans),
                                          },
                                      },
                                  ],
                              }
                            : {},
                    ),
                );
            } else if (arguments_.json) {
                print(orphans, true);
            } else if (orphans.length > 0) {
                print(formatOrphans(orphans), false);
            }
            return;
        }
        case 'remove': {
            const result = await removeWorktree({
                cwd: process.cwd(),
                preserveProfile: arguments_.preserveProfile,
                target: oneOperand(arguments_)!,
            });
            print(arguments_.json ? result : result.path, arguments_.json);
            return;
        }
        case 'prune-profiles': {
            if (arguments_.operands.length > 0)
                throw new CommandError('prune-profiles does not accept a target', 2);
            print(await pruneOrphanProfiles(process.cwd(), arguments_.apply), arguments_.json);
            return;
        }
        case 'desktop':
            await runDesktop(arguments_);
            return;
        default:
            throw new CommandError(`Unknown command: ${arguments_.command ?? ''}\n\n${USAGE}`, 2);
    }
}

if (import.meta.main) {
    try {
        await runCli(process.argv.slice(2));
    } catch (error: unknown) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = error instanceof CommandError ? error.exitCode : 1;
    }
}
