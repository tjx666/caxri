import type { AgentShellCliAction } from './tool-rows/shell/agent-shell-cli.js';
import { describeCliStep, optionValue } from './tool-rows/shell/agent-shell-cli.js';
import type { SearchPatternDialect } from './tool-rows/shell/agent-shell-search-pattern.js';
import { searchPatternTerms } from './tool-rows/shell/agent-shell-search-pattern.js';
import { withoutCapturedOutput } from './tool-rows/shell/output-capture.js';
import { expandVariables, readAssignments } from './tool-rows/shell/variables.js';
import { splitList, splitWords } from './tool-rows/shell/words.js';

/**
 * What a shell command did, when it is one of the file reads, searches, or listings an Agent runs to explore a Project,
 * or a test run, commit, push, or pull request step. The Codex app reads `sed -n '1,40p' src/app.ts` as `Read app.ts`,
 * not as a command line, so a run of exploration reads as what the Agent looked at; the same goes for `vitest run`
 * reading as a test run.
 */
export type AgentShellCommandAction =
    | AgentShellCliAction
    | AgentShellExploreStep
    /**
     * Different explorations chained in one command (`sed -n 1,40p a.ts; grep -n foo b.ts; ls src`), in order, the way
     * the Codex app lists them under one `Explored` row. Same-kind chains merge into one step instead.
     */
    | { kind: 'explore'; steps: AgentShellExploreStep[] }
    /**
     * `targets` are the test files or directories the run names; `command` is the run without wrappers such as `rtk`.
     */
    | { kind: 'test'; targets: string[]; command: string }
    | { kind: 'commit'; message?: string; isPushed: boolean }
    | { kind: 'push'; branch?: string };

/**
 * One file read, search, or listing.
 */
export type AgentShellExploreStep =
    | { kind: 'read'; paths: string[] }
    /**
     * `isFileNames` when the pattern filters a file listing (`rg --files src | rg '\.test\.ts$'`) rather than file
     * contents.
     */
    | {
          kind: 'search';
          pattern: string;
          /**
           * What the pattern looks for, as a person reads it: `grep "foo\|bar\.ts"` searches `foo` and `bar.ts`. See
           * `searchPatternTerms`.
           */
          terms: string[];
          path?: string;
          isFileNames?: boolean;
      }
    | { kind: 'list'; path?: string };

const READ_COMMANDS = new Set(['cat', 'head', 'tail', 'nl', 'bat', 'less', 'more']);
const SEARCH_COMMANDS = new Set(['rg', 'grep', 'egrep', 'ag', 'ack']);
const LIST_COMMANDS = new Set(['ls', 'find', 'fd', 'tree', 'eza']);

/**
 * Commands that only reshape what an earlier pipeline stage printed, so `cat app.ts | head -40` is still a read.
 */
const FILTER_COMMANDS = new Set([
    'head',
    'tail',
    'nl',
    'wc',
    'sort',
    'uniq',
    'cut',
    'tr',
    'sed',
    'jq',
]);

/**
 * Options whose value is the next word, per command, so `head -n 40 app.ts` names `app.ts`, not `40`.
 */
const VALUE_OPTIONS: Partial<Record<string, ReadonlySet<string>>> = {
    head: new Set(['-n', '-c']),
    tail: new Set(['-n', '-c']),
    sed: new Set(['-e', '-f']),
    rg: new Set([
        '-g',
        '-t',
        '-T',
        '-A',
        '-B',
        '-C',
        '-m',
        '-e',
        '-f',
        '-M',
        '-d',
        '-E',
        '-r',
        '-j',
        '--glob',
        '--iglob',
        '--type',
        '--type-not',
        '--type-add',
        '--type-clear',
        '--max-count',
        '--max-columns',
        '--max-depth',
        '--max-filesize',
        '--context',
        '--after-context',
        '--before-context',
        '--encoding',
        '--engine',
        '--replace',
        '--threads',
        '--color',
        '--colors',
        '--path-separator',
        '--context-separator',
        '--field-context-separator',
        '--field-match-separator',
        '--sort',
        '--sortr',
        '--pre',
        '--pre-glob',
        '--dfa-size-limit',
        '--regex-size-limit',
        '--file',
        '--regexp',
    ]),
    grep: new Set([
        '-A',
        '-B',
        '-C',
        '-m',
        '-e',
        '-f',
        '--include',
        '--exclude',
        '--exclude-dir',
        '--exclude-from',
        '--max-count',
        '--context',
        '--after-context',
        '--before-context',
        '--regexp',
        '--file',
        '--color',
        '--binary-files',
        '--directories',
        '--devices',
        '--label',
    ]),
    find: new Set([
        '-name',
        '-iname',
        '-path',
        '-type',
        '-maxdepth',
        '-mindepth',
        '-newer',
        '-size',
    ]),
};

/**
 * A commit message or pull request body passed as `"$(cat <<'EOF' ... EOF)"` spans lines and a substitution no word
 * split reads. It is replaced by its first line, quoted, which is all a one-line title shows.
 */
const HEREDOC_START = /"?\$\(\s*cat\s+<<-?\s*(['"]?)(\w+)\1[ \t]*\n/u;

export function inlineHeredocs(command: string): string {
    let rest = command;
    let result = '';
    for (let start = HEREDOC_START.exec(rest); start; start = HEREDOC_START.exec(rest)) {
        const tag = start[2];
        const bodyStart = start.index + start[0].length;
        const lines = rest.slice(bodyStart).split('\n');
        const endLine = lines.findIndex((line) => line.trim() === tag);
        if (endLine === -1) return command;
        const close = /^\s*\)"?/u.exec(lines.slice(endLine + 1).join('\n'));
        if (!close) return command;
        const firstLine = lines.slice(0, endLine).find((line) => line.trim() !== '') ?? '';
        const consumed = lines.slice(0, endLine + 1).join('\n').length + 1 + close[0].length;
        result += `${rest.slice(0, start.index)}'${firstLine.trim().replaceAll("'", '')}'`;
        rest = rest.slice(bodyStart + consumed);
    }
    return result + rest;
}

/**
 * A heredoc fed to a command's standard input, ending its line: `git commit -q -F - <<'EOF'`.
 */
const HEREDOC_INPUT = /(\s-F\s+-|\s--file[= ]-)?\s+<<-?\s*(['"]?)(\w+)\2[ \t]*\n/u;

/**
 * A heredoc fed to a command (`git commit -F - <<'EOF'`) is the command's input, not part of what it does, so it is
 * dropped with its body, the way {@link inlineHeredocs} handles a substituted one: `-F -` reads its first line as the
 * commit message (`-m '<first line>'`). An unterminated heredoc leaves the command unchanged.
 */
function inlineHeredocInputs(command: string): string {
    let rest = command;
    let result = '';
    for (let start = HEREDOC_INPUT.exec(rest); start; start = HEREDOC_INPUT.exec(rest)) {
        const [opener, fileOption, , tag] = start;
        const lines = rest.slice(start.index + opener.length).split('\n');
        const endLine = lines.findIndex((line) => line.trim() === tag);
        if (endLine === -1) return command;
        const firstLine = lines.slice(0, endLine).find((line) => line.trim() !== '') ?? '';
        result += rest.slice(0, start.index);
        if (fileOption) result += ` -m '${firstLine.trim().replaceAll("'", '')}'`;
        rest = `\n${lines.slice(endLine + 1).join('\n')}`;
    }
    return result + rest;
}

/**
 * Redirections an Agent adds only to merge or silence output (`2>&1`, `2>/dev/null`); they change nothing a row names,
 * while any other redirection still makes the command unreadable to {@link splitWords}.
 */
const OUTPUT_PLUMBING = /\s+(?:\d?>&\d|&?\d?>\s*\/dev\/null)(?=\s|$|[;|]|&&)/gu;

/**
 * Drops what only changes how a command runs, not what it does: environment assignments, `env`, `time`, and the `rtk`
 * output compressor (`rtk vitest run`, `rtk git push`).
 */
const WRAPPERS = new Set(['command', 'env', 'rtk', 'time']);

function withoutWrappers(words: readonly string[]): string[] {
    let rest = [...words];
    for (;;) {
        const [first = ''] = rest;
        if (!WRAPPERS.has(first) && !/^[A-Za-z_]\w*=/u.test(first)) return rest;
        rest = rest.slice(1);
    }
}

/**
 * The positional words after the command name, skipping options and the values they take.
 */
function positionals(
    name: string,
    arguments_: readonly string[],
): { values: string[]; pattern?: string } {
    const valueOptions = VALUE_OPTIONS[name];
    const values: string[] = [];
    let pattern: string | undefined;
    for (let index = 0; index < arguments_.length; index += 1) {
        const argument = arguments_[index] ?? '';
        if (argument === '--') {
            values.push(...arguments_.slice(index + 1));
            break;
        }
        if (argument !== '-' && argument.startsWith('-')) {
            if (argument.startsWith('--regexp=')) {
                pattern = argument.slice('--regexp='.length);
                continue;
            }
            if (valueOptions?.has(argument)) {
                if (argument === '-e' || argument === '--regexp')
                    pattern = arguments_.at(index + 1);
                index += 1;
            }
            continue;
        }
        values.push(argument);
    }
    return pattern === undefined ? { values } : { values, pattern };
}

/**
 * Which regular expression syntax a search command reads its pattern in. Short flags may be clustered (`grep -rnE`).
 */
function searchDialect(name: string, arguments_: readonly string[]): SearchPatternDialect {
    const hasFlag = (short: string, long: readonly string[]): boolean =>
        arguments_.some(
            (argument) =>
                long.includes(argument) ||
                (/^-[A-Za-z]+$/u.test(argument) && argument.includes(short)),
        );
    if (name === 'ag' || name === 'ack') return hasFlag('Q', ['--literal']) ? 'fixed' : 'extended';
    if (hasFlag('F', ['--fixed-strings'])) return 'fixed';
    if (name !== 'grep') return 'extended';
    return hasFlag('E', ['--extended-regexp']) || hasFlag('P', ['--perl-regexp'])
        ? 'extended'
        : 'basic';
}

function describeStage(words: readonly string[]): ExploreAction | null {
    const [name = '', ...arguments_] = words;
    const { values, pattern: optionPattern } = positionals(name, arguments_);
    if (READ_COMMANDS.has(name)) return values.length > 0 ? { kind: 'read', paths: values } : null;
    if (name === 'sed') {
        // Only `sed -n '1,40p' file` prints a file; any other script edits or transforms it.
        if (!arguments_.includes('-n') || arguments_.includes('-i')) return null;
        const paths = optionPattern === undefined ? values.slice(1) : values;
        return paths.length > 0 ? { kind: 'read', paths } : null;
    }
    if (SEARCH_COMMANDS.has(name)) {
        if (name === 'rg' && arguments_.includes('--files')) {
            const path = values.at(0);
            return path === undefined ? { kind: 'list' } : { kind: 'list', path };
        }
        const pattern = optionPattern ?? values.at(0);
        if (pattern === undefined) return null;
        const terms = searchPatternTerms(pattern, searchDialect(name, arguments_));
        const path = values.at(optionPattern === undefined ? 1 : 0);
        return path === undefined
            ? { kind: 'search', pattern, terms }
            : { kind: 'search', pattern, terms, path };
    }
    if (LIST_COMMANDS.has(name)) {
        const path = values.at(0);
        return path === undefined ? { kind: 'list' } : { kind: 'list', path };
    }
    return null;
}

type ExploreAction = AgentShellExploreStep;

/**
 * One pipeline that explores: its first stage reads, searches, or lists, and every later stage only filters what it
 * printed (`cat app.ts | head -40`). A search over a file listing (`rg --files src | rg test`) finds files by name.
 */
function describeExplorePipeline(stages: readonly string[][]): ExploreAction | null {
    const [first = [], ...rest] = stages;
    const action = describeStage(first);
    if (!action) return null;
    let filtered: ExploreAction = action;
    for (const words of rest) {
        const [name = ''] = words;
        if (FILTER_COMMANDS.has(name)) continue;
        if (!SEARCH_COMMANDS.has(name)) return null;
        const filter = describeStage(words);
        if (filter?.kind !== 'search' || filtered.kind !== 'list') return null;
        filtered = {
            kind: 'search',
            pattern: filter.pattern,
            terms: filter.terms,
            ...(filtered.path !== undefined && { path: filtered.path }),
            isFileNames: true,
        };
    }
    return filtered;
}

/**
 * Several explorations chained with `&&` or `;` read as one. When they do the same thing, reads list every file (`sed
 * -n 1,40p a.ts && sed -n 1,40p b.ts` reads `a.ts, b.ts`), and searches or listings keep the first. Different kinds
 * stay in order as one `explore` action, with adjacent reads merged the same way.
 */
function mergeExplorations(
    actions: readonly ExploreAction[],
): ExploreAction | Extract<AgentShellCommandAction, { kind: 'explore' }> | null {
    const first = actions.at(0);
    if (!first) return null;
    if (actions.every((action) => action.kind === first.kind)) {
        if (first.kind !== 'read') return first;
        const paths = actions.flatMap((action) => (action.kind === 'read' ? action.paths : []));
        return { kind: 'read', paths: [...new Set(paths)] };
    }
    const steps: ExploreAction[] = [];
    for (const action of actions) {
        const previous = steps.at(-1);
        if (previous?.kind === 'read' && action.kind === 'read')
            steps[steps.length - 1] = {
                kind: 'read',
                paths: [...new Set([...previous.paths, ...action.paths])],
            };
        else steps.push(action);
    }
    return { kind: 'explore', steps };
}

/**
 * `echo ---` between explorations only separates their output, so it does not stop the chain reading as exploration.
 */
function isOutputSeparator(stages: readonly string[][]): boolean {
    return stages.length === 1 && stages[0]?.[0] === 'echo';
}

/**
 * Package runners that only fetch or locate the tool they start: `bunx vitest`, `pnpm exec jest`, `uv run pytest`.
 */
const RUNNER_PREFIXES = new Set(['bunx', 'npx', 'pnpx']);

/**
 * Tools that start another tool after one subcommand (`pnpm exec`, `uv run`, `python -m`).
 */
const RUNNER_SUBCOMMANDS: Readonly<Record<string, readonly string[] | undefined>> = {
    bun: ['x'],
    pnpm: ['exec', 'dlx'],
    poetry: ['run'],
    python: ['-m'],
    python3: ['-m'],
    uv: ['run'],
    yarn: ['exec', 'dlx'],
};

function withoutRunner(words: readonly string[]): string[] {
    const [name = '', second = ''] = words;
    let rest: string[];
    if (RUNNER_PREFIXES.has(name)) rest = words.slice(1);
    else if (RUNNER_SUBCOMMANDS[name]?.includes(second)) rest = words.slice(2);
    else return [...words];
    // The runner's own flags (`bunx --bun`, `npx -y`) come before the tool.
    while (rest[0]?.startsWith('-')) rest = rest.slice(1);
    return rest;
}

/**
 * Test runners started by name, and the subcommand that must follow when the tool does more than test.
 */
const TEST_RUNNERS: Readonly<Record<string, string | undefined>> = {
    ava: undefined,
    jest: undefined,
    mocha: undefined,
    pytest: undefined,
    rspec: undefined,
    vitest: undefined,
    phpunit: undefined,
    playwright: 'test',
    deno: 'test',
    go: 'test',
    cargo: 'test',
    dotnet: 'test',
    swift: 'test',
    mix: 'test',
};

/**
 * Options of a test run whose value is the next word and never a test file (`-c vitest.config.ts`, `-t "name"`).
 */
const TEST_VALUE_OPTIONS = new Set([
    '-c',
    '--config',
    '-t',
    '--testNamePattern',
    '-g',
    '--grep',
    '--project',
    '--reporter',
    '--shard',
    '-k',
    '-m',
]);

const PACKAGE_MANAGERS = new Set(['bun', 'npm', 'pnpm', 'yarn']);

/**
 * The words after the runner when `words` runs tests: a test runner (`vitest run`, `go test`), or a package script
 * named `test` or `test:*` (`bun run test`, `pnpm test:unit`). `undefined` for anything else.
 */
function testArguments(words: readonly string[]): string[] | undefined {
    const [name = '', second = '', third = ''] = words;
    if (PACKAGE_MANAGERS.has(name)) {
        const isRun = second === 'run' || second === 'run-script';
        const script = isRun ? third : second;
        // `bun test` is Bun's own runner and `npm t` npm's alias; both pass the rest on like a `test` script.
        if (/^test(?::|$)/u.test(script) || (name === 'npm' && script === 't'))
            return words.slice(isRun ? 3 : 2);
        // `pnpm vitest` and `bun run vitest` start the project's own runner binary.
        const rest = words.slice(isRun ? 2 : 1);
        return Object.hasOwn(TEST_RUNNERS, script) ? testArguments(rest) : undefined;
    }
    if (!Object.hasOwn(TEST_RUNNERS, name)) return undefined;
    const subcommand = TEST_RUNNERS[name];
    if (subcommand !== undefined) return second === subcommand ? words.slice(2) : undefined;
    if (name === 'vitest' && (second === 'bench' || second === 'init')) return undefined;
    return words.slice(1).filter((word) => word !== 'run' && word !== 'watch');
}

/**
 * The test files or directories a test run names, skipping options and their values. A bare word that is not a path
 * (`go test ./...` is one, a test name filter is not) is left out.
 */
function testTargets(arguments_: readonly string[]): string[] {
    const targets: string[] = [];
    for (let index = 0; index < arguments_.length; index += 1) {
        const argument = arguments_[index] ?? '';
        if (argument.startsWith('-')) {
            if (TEST_VALUE_OPTIONS.has(argument)) index += 1;
            continue;
        }
        if (/[\\/]|\.[a-z]+$/iu.test(argument)) targets.push(argument);
    }
    return targets;
}

/**
 * Git subcommands that only look at or stage the work, so `git add -A && git commit -m x` still reads as a commit.
 */
const GIT_SETUP_COMMANDS = new Set(['add', 'status', 'diff', 'log', 'fetch', 'show', 'stash']);

type StepAction = Exclude<AgentShellCommandAction, ExploreAction | { kind: 'explore' }>;

/**
 * What one command (its first pipeline stage, filters after it ignored) does among tests, Git, and pull requests:
 * `setup` for a step such as `cd` or `git add` that only prepares the action next to it.
 */
function describeStep(words: readonly string[], text: string): StepAction | 'setup' | null {
    const [name = ''] = words;
    if (name === 'cd') return 'setup';
    if (name === 'git') {
        let rest = words.slice(1);
        // Global options before the subcommand (`git -C apps/server commit`).
        while (rest[0] === '-C' || rest[0] === '-c') rest = rest.slice(2);
        const [subcommand = '', ...arguments_] = rest;
        if (GIT_SETUP_COMMANDS.has(subcommand)) return 'setup';
        if (subcommand === 'commit') {
            const message = optionValue(arguments_, ['-m', '--message', '-am']);
            return {
                kind: 'commit',
                isPushed: false,
                ...(message?.trim() && { message: message.trim() }),
            };
        }
        if (subcommand === 'push') {
            const [, branch] = arguments_.filter((word) => !word.startsWith('-'));
            return branch ? { kind: 'push', branch } : { kind: 'push' };
        }
        return null;
    }
    const cliStep = describeCliStep(words, text);
    if (cliStep) return cliStep;
    const runnerWords = withoutRunner(words);
    const arguments_ = testArguments(runnerWords);
    if (arguments_ === undefined) return null;
    return { kind: 'test', targets: testTargets(arguments_), command: text };
}

/**
 * Steps chained together read as one when they are one action with its preparation (`git add -A && git commit`), or the
 * same action repeated: test runs list every target, and a commit followed by a push reads as both.
 */
function mergeSteps(steps: readonly StepAction[]): StepAction | null {
    const first = steps.at(0);
    if (!first) return null;
    if (first.kind === 'test' && steps.every((step) => step.kind === 'test'))
        return {
            ...first,
            targets: [...new Set(steps.flatMap((step) => step.targets))],
        };
    if (first.kind === 'commit' && steps.slice(1).every((step) => step.kind === 'push'))
        return { ...first, isPushed: steps.length > 1 };
    return steps.length === 1 ? first : null;
}

/**
 * Reads an (already unwrapped) shell command as the action it performs; anything else returns `null` and stays a plain
 * `Ran …` row. Within each command only the first pipeline stage acts, and every later stage must be a filter such as
 * `head`. `cd <dir>` steps only move where later commands run.
 */
export function describeShellCommand(command: string): AgentShellCommandAction | null {
    const inlined = inlineHeredocInputs(inlineHeredocs(command.trim()));
    const listed = splitList(inlined.replaceAll(OUTPUT_PLUMBING, ''));
    if (!listed) return null;
    const commands = withoutCapturedOutput(listed);
    const parsed: Array<{ stages: string[][]; text: string }> = [];
    const variables = new Map<string, string>();
    for (const stages of commands) {
        const words = stages.map((stage) => splitWords(expandVariables(stage, variables)));
        if (words.some((stage) => !stage?.[0])) return null;
        const [first = [], ...rest] = words as string[][];
        // `R=docs/references` on its own only names a path the commands after it use.
        const isAssignment = rest.length === 0 && readAssignments(first, variables);
        if (isAssignment === null) return null;
        if (isAssignment) continue;
        const unwrapped = withoutWrappers(first);
        if (unwrapped.length === 0) return null;
        parsed.push({
            stages: [unwrapped, ...rest.map((stage) => withoutWrappers(stage))],
            text: unwrapped.join(' '),
        });
    }
    const body = parsed.filter(({ stages }) => !(stages.length === 1 && stages[0]?.[0] === 'cd'));
    const explorations = body
        .filter(({ stages }) => !isOutputSeparator(stages))
        .map(({ stages }) => describeExplorePipeline(stages));
    if (explorations.length > 0 && explorations.every(Boolean))
        return mergeExplorations(explorations as ExploreAction[]);
    const steps: StepAction[] = [];
    for (const { stages, text } of body) {
        const [first = [], ...rest] = stages;
        if (rest.some(([name = '']) => !FILTER_COMMANDS.has(name))) return null;
        const step = describeStep(first, text);
        if (step === null) return null;
        if (step !== 'setup') steps.push(step);
    }
    return mergeSteps(steps);
}
