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
            `--surface starts a new task; ${continuation} keeps the surface of the task it continues`,
        );
    return { surface: SURFACE_FLAGS[value as keyof typeof SURFACE_FLAGS] };
}

const providerUsage = delegationProviderSchema.options.join('|');
const typeUsage = delegationTypeSchema.options.join('|');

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

async function createParameters(tokens: readonly string[]) {
    const values = new Map<string, string>();
    // `--new-session`, `--handoff`, `--consult`, and `--independent` are the valueless flags; everything else is
    // `--flag value`.
    const switches = new Set(['--new-session', '--handoff', '--consult', '--independent']);
    for (const flag of switches)
        if (tokens.filter((token) => token === flag).length > 1)
            throw new CaxriError('VALIDATION', `Pass ${flag} at most once`);
    const type = typeParameter(tokens);
    const isNewSession = Boolean(type) || tokens.includes('--new-session');
    const isHandoff = tokens.includes('--handoff');
    const isConsult = tokens.includes('--consult');
    const isIndependent = tokens.includes('--independent');
    const valueTokens = tokens.filter((token) => !switches.has(token));
    if (type)
        for (const flag of TYPE_EXCLUSIVE_FLAGS)
            if (tokens.includes(flag))
                throw new CaxriError(
                    'VALIDATION',
                    `--type starts its own new Session; remove ${flag}`,
                );
    for (let index = 0; index < valueTokens.length; index += 2) {
        const flag = valueTokens[index];
        const value = valueTokens[index + 1];
        if (!value || !createFlags.has(flag) || value.startsWith('--') || values.has(flag))
            throw new CaxriError(
                'VALIDATION',
                'Delegation requires unique project, session, provider and prompt-file options',
            );
        values.set(flag, value);
    }
    const projectId = values.get('--project');
    const projectPath = values.get('--project-path');
    if (projectId && projectPath)
        throw new CaxriError('VALIDATION', 'Pass --project or --project-path, not both');
    if (projectPath && !isNewSession)
        throw new CaxriError('VALIDATION', '--project-path applies only with --new-session');
    const sessionId = values.get('--session');
    const path = values.get('--prompt-file');
    if (!path || !(type ?? projectId ?? projectPath) || Boolean(sessionId) === isNewSession)
        throw new CaxriError(
            'VALIDATION',
            'Delegation requires --project or --project-path, one of --session, --new-session or --type, and --prompt-file',
        );
    if (isNewSession !== values.has('--title'))
        throw new CaxriError(
            'VALIDATION',
            'Name a new Session with --title; --title applies only with --new-session or --type',
        );
    if (!isNewSession && values.has('--worktree'))
        throw new CaxriError('VALIDATION', '--worktree applies only with --new-session');
    if (isHandoff && !isNewSession)
        throw new CaxriError('VALIDATION', '--handoff applies only with --new-session');
    if (isConsult && !isNewSession)
        throw new CaxriError('VALIDATION', '--consult applies only with --new-session');
    if (isIndependent && !isNewSession)
        throw new CaxriError('VALIDATION', '--independent applies only with --new-session');
    if ([isHandoff, isConsult, isIndependent].filter(Boolean).length > 1)
        throw new CaxriError(
            'VALIDATION',
            'Pass only one of --handoff, --consult or --independent',
        );
    const continuation = (['--follow-up', '--resume', '--continue-handover'] as const).find(
        (flag) => values.has(flag),
    );
    return agentDelegationCreateRequestSchema.parse({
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
}

function typeParameter(tokens: readonly string[]) {
    const index = tokens.indexOf('--type');
    if (index === -1) return;
    const parsed = delegationTypeSchema.safeParse(tokens[index + 1]);
    if (!parsed.success) throw new CaxriError('VALIDATION', `--type must be one of ${typeUsage}`);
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
