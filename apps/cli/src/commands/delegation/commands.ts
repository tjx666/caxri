import { resolve } from 'node:path';

import {
    agentDelegationCreateRequestSchema,
    CaxriError,
    delegationProviderSchema,
    delegationTypeSchema,
    MAX_DELEGATION_WAIT_TASKS,
} from '@caxri/protocol';

import { AGENT_SESSION_COMMANDS } from '../agent-session';
import { readBoundedTextFile } from '../text-file';
import type { RemoteCommandDefinition } from '../types';
import { DELEGATION_APPROVAL_COMMANDS } from './approval';
import { DELEGATION_HAND_BACK_COMMANDS } from './hand-back';
import { DELEGATION_HISTORY_COMMANDS } from './history';
import { DELEGATION_QUESTION_COMMANDS } from './question';
import { DELEGATION_REDIRECT_COMMANDS } from './redirect';

const createFlags = new Set([
    '--project',
    '--project-path',
    '--session',
    '--provider',
    '--preset',
    '--type',
    '--model',
    '--effort',
    '--caller',
    '--prompt-file',
    '--follow-up',
    '--resume',
    '--continue-handover',
    '--title',
    '--worktree',
    '--surface',
]);

/**
 * The CLI says `terminal`, the product term; the protocol's `TerminalSurface` says `pty`.
 */
const SURFACE_FLAGS = { chat: 'chat', terminal: 'pty' } as const;

function surfaceParameter(
    value: string | undefined,
    continuation: string | undefined,
): { surface: (typeof SURFACE_FLAGS)[keyof typeof SURFACE_FLAGS] } | undefined {
    if (value === undefined) return undefined;
    if (!Object.hasOwn(SURFACE_FLAGS, value))
        throw new CaxriError('VALIDATION', '--surface must be chat or terminal');
    if (continuation)
        throw new CaxriError(
            'VALIDATION',
            `--surface starts a new task; ${continuation} keeps the surface of the task it continues (remove --surface to continue)`,
        );
    return { surface: SURFACE_FLAGS[value as keyof typeof SURFACE_FLAGS] };
}

const providerUsage = delegationProviderSchema.options.join('|');
const typeUsage = delegationTypeSchema.options.join('|');

const createSwitches = new Set(['--new-session', '--handoff', '--consult', '--independent']);
const CONTINUATION_FLAGS = new Set(['--follow-up', '--resume', '--continue-handover']);
const CREATE_USAGE_HINT = `Use --type <${typeUsage}> --title <title> --prompt-file <path> or --project <id> --new-session --title <title> --provider <${providerUsage}> --prompt-file <path>.`;
const TYPE_USAGE_HINT = `Use --type <${typeUsage}> --title <title> [--project <id> | --project-path <dir>] --prompt-file <path>.`;
const NEW_SESSION_USAGE_HINT = `Use (--project <id> | --project-path <dir>) --new-session --title <title> --provider <${providerUsage}> --prompt-file <path>.`;
const EXISTING_SESSION_USAGE_HINT = `Use --project <id> --session <id> (--provider <${providerUsage}> | --follow-up <task-id>) --prompt-file <path>.`;

/**
 * `--type` starts its own new Session in the caller's Project and decides its relation, so it stands in for
 * `--new-session` and takes none of the flags that choose a Session, an Agent, or a relation.
 */
const TYPE_EXCLUSIVE_FLAGS = [
    '--session',
    '--new-session',
    '--handoff',
    '--consult',
    '--independent',
    '--worktree',
    '--preset',
    '--follow-up',
    '--resume',
    '--continue-handover',
] as const;

function parseCreateTokens(tokens: readonly string[]): {
    switches: Set<string>;
    values: Map<string, string>;
} {
    const enabledSwitches = new Set<string>();
    const values = new Map<string, string>();
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        if (createSwitches.has(token)) {
            if (enabledSwitches.has(token))
                throw new CaxriError(
                    'VALIDATION',
                    `Duplicate option: ${token} (pass ${token} at most once). ${CREATE_USAGE_HINT}`,
                );
            enabledSwitches.add(token);
            continue;
        }
        if (!createFlags.has(token)) {
            if (token.startsWith('-')) {
                const optionName = token.split('=', 1)[0];
                if (token.includes('=') && createFlags.has(optionName))
                    throw new CaxriError(
                        'VALIDATION',
                        `Option ${optionName} requires a space before its value (pass ${optionName} <value>, not ${optionName}=<value>). ${CREATE_USAGE_HINT}`,
                    );
                if (token.includes('=') && createSwitches.has(optionName))
                    throw new CaxriError(
                        'VALIDATION',
                        `Option ${optionName} takes no value (pass ${optionName} alone). ${CREATE_USAGE_HINT}`,
                    );
                if (/^-[\w-]+$/u.test(optionName))
                    throw new CaxriError(
                        'VALIDATION',
                        `Unknown option: ${optionName}. ${CREATE_USAGE_HINT}`,
                    );
                // Do not echo malformed dash-prefixed tokens (such as pasted "- ..." text).
                throw new CaxriError(
                    'VALIDATION',
                    `Unknown option (pass options as --flag <value>, and task text via --prompt-file <path>). ${CREATE_USAGE_HINT}`,
                );
            }
            // Do not echo raw positional tokens, which may hold accidentally pasted prompt text.
            throw new CaxriError(
                'VALIDATION',
                `Unexpected positional argument (pass options as --flag <value>, and task text via --prompt-file <path>). ${CREATE_USAGE_HINT}`,
            );
        }
        if (values.has(token))
            throw new CaxriError('VALIDATION', `Duplicate option: ${token}. ${CREATE_USAGE_HINT}`);
        const value = tokens[index + 1];
        if (!value || value.startsWith('--'))
            throw new CaxriError(
                'VALIDATION',
                `Option ${token} requires a value. ${CREATE_USAGE_HINT}`,
            );
        values.set(token, value);
        index += 1;
    }
    return { switches: enabledSwitches, values };
}

function parseDelegationType(rawType: string | undefined) {
    if (rawType === undefined) return;
    const parsed = delegationTypeSchema.safeParse(rawType);
    if (!parsed.success)
        throw new CaxriError(
            'VALIDATION',
            `--type must be one of ${typeUsage}. ${TYPE_USAGE_HINT}`,
        );
    return parsed.data;
}

async function createParameters(tokens: readonly string[]) {
    const { switches: enabledSwitches, values } = parseCreateTokens(tokens);
    const type = parseDelegationType(values.get('--type'));
    const isNewSession = Boolean(type) || enabledSwitches.has('--new-session');
    const isHandoff = enabledSwitches.has('--handoff');
    const isConsult = enabledSwitches.has('--consult');
    const isIndependent = enabledSwitches.has('--independent');
    if (type)
        for (const flag of TYPE_EXCLUSIVE_FLAGS)
            if (enabledSwitches.has(flag) || values.has(flag))
                throw new CaxriError(
                    'VALIDATION',
                    CONTINUATION_FLAGS.has(flag)
                        ? `--type starts its own new Session; remove ${flag} to start a new ${type} task, or drop --type (and --title) to continue with --project <id> --session <id> ${flag} <task-id> --prompt-file <path>.`
                        : `--type starts its own new Session; remove ${flag}. ${TYPE_USAGE_HINT}`,
                );
    const projectId = values.get('--project');
    const projectPath = values.get('--project-path');
    if (projectId && projectPath)
        throw new CaxriError(
            'VALIDATION',
            `Pass --project or --project-path, not both. ${CREATE_USAGE_HINT}`,
        );
    if (projectPath && !isNewSession)
        throw new CaxriError(
            'VALIDATION',
            `--project-path applies only with --new-session or --type. Use --type <${typeUsage}> --title <title> --project-path <dir> --prompt-file <path> or --project-path <dir> --new-session --title <title> --provider <${providerUsage}> --prompt-file <path>.`,
        );
    const sessionId = values.get('--session');
    const path = values.get('--prompt-file');
    if (!path)
        throw new CaxriError(
            'VALIDATION',
            `Missing required option --prompt-file <path>. ${type ? TYPE_USAGE_HINT : CREATE_USAGE_HINT}`,
        );
    if (!(type ?? projectId ?? projectPath))
        throw new CaxriError(
            'VALIDATION',
            `Missing required --project or --project-path (or use --type <${typeUsage}> for the current Project). ${CREATE_USAGE_HINT}`,
        );
    if (isNewSession && sessionId)
        throw new CaxriError(
            'VALIDATION',
            `Pass only one of --session, --new-session or --type, not both --session and --new-session. ${CREATE_USAGE_HINT}`,
        );
    if (!sessionId && !isNewSession)
        throw new CaxriError(
            'VALIDATION',
            `Missing Session target: pass one of --session, --new-session or --type. ${CREATE_USAGE_HINT}`,
        );
    if (isNewSession && !values.has('--title'))
        throw new CaxriError(
            'VALIDATION',
            `Missing required --title <title> to name the new Session (match your own Session's language, without a generic prefix). ${type ? TYPE_USAGE_HINT : NEW_SESSION_USAGE_HINT}`,
        );
    if (!isNewSession && values.has('--title'))
        throw new CaxriError(
            'VALIDATION',
            `Remove --title when targeting an existing --session; --title applies only with --new-session or --type. ${EXISTING_SESSION_USAGE_HINT}`,
        );
    if (!isNewSession && values.has('--worktree'))
        throw new CaxriError(
            'VALIDATION',
            `--worktree applies only with --new-session; add --new-session --title <title> or remove --worktree. ${NEW_SESSION_USAGE_HINT}`,
        );
    if (isHandoff && !isNewSession)
        throw new CaxriError(
            'VALIDATION',
            `--handoff applies only with --new-session; add --new-session --title <title> or remove --handoff. ${NEW_SESSION_USAGE_HINT}`,
        );
    if (isConsult && !isNewSession)
        throw new CaxriError(
            'VALIDATION',
            `--consult applies only with --new-session; add --new-session --title <title> or remove --consult. ${NEW_SESSION_USAGE_HINT}`,
        );
    if (isIndependent && !isNewSession)
        throw new CaxriError(
            'VALIDATION',
            `--independent applies only with --new-session; add --new-session --title <title> or remove --independent. ${NEW_SESSION_USAGE_HINT}`,
        );
    if ([isHandoff, isConsult, isIndependent].filter(Boolean).length > 1)
        throw new CaxriError(
            'VALIDATION',
            `Pass only one of --handoff, --consult or --independent. ${NEW_SESSION_USAGE_HINT}`,
        );
    const continuation = [...CONTINUATION_FLAGS].find((flag) => values.has(flag));
    if (isNewSession && continuation)
        throw new CaxriError(
            'VALIDATION',
            `--new-session starts a new task and cannot be combined with ${continuation}; remove ${continuation} to start a new Session, or use --project <id> --session <id> ${continuation} <task-id> --prompt-file <path>.`,
        );
    const parsed = agentDelegationCreateRequestSchema.safeParse({
        ...surfaceParameter(values.get('--surface'), continuation),
        ...(projectId && { projectId }),
        // Resolved here, from the shell's directory, because the Server has no working directory of the caller's.
        ...(projectPath && { projectPath: resolve(projectPath) }),
        ...(sessionId && { sessionId }),
        ...(isNewSession && { newSession: true }),
        ...(type && { type }),
        ...(isHandoff && { handoff: true }),
        ...(isConsult && { consult: true }),
        ...(isIndependent && { independent: true }),
        ...(values.has('--title') && { title: values.get('--title') }),
        ...(values.has('--worktree') && { worktreeBranch: values.get('--worktree') }),
        provider: values.get('--provider'),
        preset: values.get('--preset'),
        model: values.get('--model'),
        effort: values.get('--effort'),
        callerProvider: values.get('--caller'),
        prompt: await readBoundedTextFile(path, 16_384, 'Delegation task'),
        ...(values.has('--follow-up') && { followUpOf: values.get('--follow-up') }),
        ...(values.has('--resume') && { resumeFrom: values.get('--resume') }),
        ...(values.has('--continue-handover') && {
            continueFromHandover: values.get('--continue-handover'),
        }),
    });
    if (!parsed.success) {
        const detail = parsed.error.issues
            .slice(0, 5)
            .map((issue) =>
                issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
            )
            .join('; ');
        throw new CaxriError(
            'VALIDATION',
            `Invalid delegation options: ${detail}. ${type ? TYPE_USAGE_HINT : CREATE_USAGE_HINT}`,
        );
    }
    return parsed.data;
}

function identity(tokens: readonly string[]) {
    if (tokens.length !== 1 || tokens[0].startsWith('-'))
        throw new CaxriError('VALIDATION', 'Expected one delegation ID');
    return { delegationId: tokens[0] };
}

function waitIdentities(tokens: readonly string[]) {
    const ignoreCount = tokens.filter((token) => token === '--ignore-questions').length;
    if (ignoreCount > 1) throw new CaxriError('VALIDATION', 'Pass --ignore-questions at most once');
    const ids = tokens.filter((token) => token !== '--ignore-questions');
    const [delegationId, ...otherDelegationIds] = ids;
    if (
        !delegationId ||
        ids.length > MAX_DELEGATION_WAIT_TASKS ||
        ids.some((token) => token.startsWith('-'))
    )
        throw new CaxriError(
            'VALIDATION',
            `Expected one to ${MAX_DELEGATION_WAIT_TASKS} delegation IDs`,
        );
    return {
        delegationId,
        ...(otherDelegationIds.length > 0 && { otherDelegationIds }),
        ...(ignoreCount === 1 && { ignoreQuestions: true }),
    };
}

function listParameters(tokens: readonly string[]) {
    let isActive = false;
    let limit: number | undefined;
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        if (token === '--active') isActive = true;
        else if (token === '--limit') {
            const value = tokens[index + 1];
            if (!value || !/^\d+$/u.test(value))
                throw new CaxriError('VALIDATION', '--limit requires a positive integer');
            limit = Number(value);
            index += 1;
        } else throw new CaxriError('VALIDATION', `Unexpected argument: ${token.split('=', 1)[0]}`);
    }
    return limit === undefined ? { active: isActive } : { active: isActive, limit };
}

function transcriptParameters(tokens: readonly string[]) {
    const [delegationId, ...rest] = tokens;
    if (!delegationId || delegationId.startsWith('-'))
        throw new CaxriError('VALIDATION', 'Expected one delegation ID');
    if (rest.length === 0) return { delegationId };
    if (rest[0] !== '--after' || rest.length !== 2 || !rest[1] || rest[1].startsWith('-'))
        throw new CaxriError('VALIDATION', 'Expected --after <cursor> after the delegation ID');
    return { delegationId, after: rest[1] };
}

export const DELEGATION_COMMANDS: RemoteCommandDefinition[] = [
    {
        kind: 'remote',
        path: ['agent', 'delegate', 'presets'],
        method: 'agent.delegation.presets',
        summary: 'List the delegation presets available to this caller.',
        usage: `--project <id> --session <id> [--caller <${providerUsage}>]`,
        parseParams: (tokens) => {
            const values: Record<string, string> = {};
            const flags: Record<string, string> = {
                '--project': 'projectId',
                '--session': 'sessionId',
                '--caller': 'callerProvider',
            };
            for (let index = 0; index < tokens.length; index += 2) {
                const key = flags[tokens[index]];
                const value = tokens[index + 1];
                if (!key || !value || value.startsWith('--') || values[key])
                    throw new CaxriError(
                        'VALIDATION',
                        'Expected unique project, session and optional caller options',
                    );
                values[key] = value;
            }
            return values;
        },
    },
    {
        kind: 'remote',
        path: ['agent', 'delegate', 'stop'],
        method: 'agent.delegation.stop',
        quietIdKey: 'delegationId',
        summary: 'Interrupt your active delegated task without closing its visible Terminal.',
        usage: '<delegation-id>',
        ownerConfirmation: 'Interrupt this delegated task?',
        parseParams: identity,
    },
    {
        kind: 'remote',
        path: ['agent', 'delegate', 'wait'],
        method: 'agent.delegation.wait',
        summary:
            'Wait for the first of your tasks to settle, block, ask a question, or ask for an approval, without resending or stopping any of them; with --timeout, a timeout prints the receipt and exits 7.',
        usage: '<delegation-id> [<delegation-id>...] [--ignore-questions] [--timeout <milliseconds>]',
        parseParams: waitIdentities,
        waitsUntil: 'outcome',
    },
    {
        kind: 'remote',
        path: ['agent', 'delegate', 'create'],
        method: 'agent.delegation.create',
        quietIdKey: 'delegationId',
        summary:
            'Run a task in a visible Agent Terminal and preserve its exact result, or ask another Agent for a second opinion, a review, computer use, or an X search with --type.',
        usage: `--type <${typeUsage}> --title <text> [--project <id> | --project-path <dir>] --prompt-file <path> [--surface <chat|terminal>] | (--project <id> | --project-path <dir>) (--session <id> | --new-session --title <text> [--handoff | --consult | --independent] [--worktree <new-branch>]) --prompt-file <path> [--preset <name> | --provider <${providerUsage}> [--model <name>] [--effort <level>]] [--caller <${providerUsage}>] [--surface <chat|terminal>] [--follow-up <id> | --resume <id> | --continue-handover <id>]`,
        ownerConfirmation:
            'Create this visible Agent delegation, adding its folder as a Project if needed?',
        parseParams: createParameters,
    },
    {
        kind: 'remote',
        path: ['agent', 'delegate', 'status'],
        method: 'agent.delegation.status',
        quietIdKey: 'delegationId',
        summary: 'Read the state of one visible Agent delegation.',
        usage: '<delegation-id>',
        parseParams: identity,
    },
    {
        kind: 'remote',
        path: ['agent', 'delegate', 'result'],
        method: 'agent.delegation.result',
        summary: 'Retrieve the private answer for one exact delegated task.',
        usage: '<delegation-id>',
        parseParams: identity,
    },
    {
        kind: 'remote',
        path: ['agent', 'delegate', 'transcript'],
        method: 'agent.delegation.transcript',
        summary:
            'Read what one of your delegated Agent Chats did, a page at a time, without interrupting it.',
        usage: '<delegation-id> [--after <cursor>]',
        parseParams: transcriptParameters,
    },
    {
        kind: 'remote',
        path: ['agent', 'delegate', 'list'],
        method: 'agent.delegation.list',
        quietKey: 'delegations',
        quietIdKey: 'delegationId',
        summary: 'List your own delegated tasks, newest first.',
        usage: '[--active] [--limit <count>]',
        parseParams: listParameters,
    },
    ...DELEGATION_REDIRECT_COMMANDS,
    ...DELEGATION_HAND_BACK_COMMANDS,
    ...DELEGATION_HISTORY_COMMANDS,
    ...DELEGATION_QUESTION_COMMANDS,
    ...DELEGATION_APPROVAL_COMMANDS,
    /**
     * Managing the Sessions `--new-session` created.
     */
    ...AGENT_SESSION_COMMANDS,
];
