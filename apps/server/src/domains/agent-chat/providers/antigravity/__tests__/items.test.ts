import { describe, expect, it } from 'vitest';

import { NETWORK_ERROR_CONTINUE_PROMPT } from '../../../continuation/transient-network-error';
import { USAGE_LIMIT_CONTINUE_PROMPT } from '../../../continuation/usage-limit-continue-prompt';
import type { AcpToolCall } from '../../acp/items';
import { AcpUpdates } from '../../acp/updates';
import {
    antigravityCommands,
    antigravityConfigState,
    antigravityInBandError,
    antigravityMode,
    antigravityModels,
    antigravityPermission,
    antigravityProposedPlan,
    antigravitySystemPromptMeta,
    antigravityUsage,
    antigravityUsageLimitError,
    extractAntigravityModelEfforts,
    isAntigravityNoOpCompaction,
    isAntigravityUnknownModelIdError,
} from '../items';
import { antigravityToolPresentation } from '../tools';

/**
 * The `configOptions` shape `agy acp` 1.4.11 returns from `session/new`.
 */
const CONFIG_OPTIONS = [
    {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'gemini-fake-flash',
        options: [
            { value: 'gemini-fake-flash', name: 'Gemini Fake Flash' },
            { value: 'gemini-fake-pro', name: 'Gemini Fake Pro' },
        ],
    },
    {
        id: 'thought_level',
        name: 'Thinking',
        category: 'thought_level',
        type: 'select',
        currentValue: 'high',
        options: ['low', 'medium', 'high'].map((value) => ({ value, name: value })),
    },
];

describe('Antigravity config options', () => {
    it('lists each model once with the thinking levels as its efforts', () => {
        expect(antigravityModels(CONFIG_OPTIONS)).toEqual([
            {
                id: 'gemini-fake-flash',
                displayName: 'Gemini Fake Flash',
                efforts: ['low', 'medium', 'high'],
                defaultEffort: 'high',
            },
            {
                id: 'gemini-fake-pro',
                displayName: 'Gemini Fake Pro',
                efforts: ['low', 'medium', 'high'],
                defaultEffort: 'high',
            },
        ]);
    });

    it('reads the current model and thinking level', () => {
        expect(antigravityConfigState(CONFIG_OPTIONS)).toMatchObject({
            model: 'gemini-fake-flash',
            effort: 'high',
        });
        expect(antigravityConfigState(undefined)).toEqual({});
    });
});

describe('antigravityUsage', () => {
    it('reads the standard usage total with an estimated cache lifetime', () => {
        expect(
            antigravityUsage({ stopReason: 'end_turn', usage: { totalTokens: 900 } }, undefined, 5),
        ).toEqual({ totalTokens: 900, cacheTtlMinutes: 60, lastResponseAt: 5 });
        expect(antigravityUsage({ stopReason: 'end_turn' }, undefined, 5)).toBeUndefined();
    });

    it('prefers the context a usage_update reported, with its window', () => {
        expect(
            antigravityUsage(
                { stopReason: 'end_turn', usage: { totalTokens: 900 } },
                { used: 8_693, size: 1_048_576 },
                5,
            ),
        ).toEqual({
            totalTokens: 8_693,
            contextWindow: 1_048_576,
            cacheTtlMinutes: 60,
            lastResponseAt: 5,
        });
    });

    it('omits lastResponseAt when respondedAt is null (session/load replay)', () => {
        expect(antigravityUsage(undefined, { used: 220_000, size: 1_048_576 }, null)).toEqual({
            totalTokens: 220_000,
            contextWindow: 1_048_576,
            cacheTtlMinutes: 60,
        });
    });
});

describe('antigravity session modes', () => {
    it('maps each permission to the mode agy acp runs it in, plan mode first', () => {
        expect(antigravityMode({ permissionMode: 'ask', planMode: false })).toBe('default');
        expect(antigravityMode({ permissionMode: 'acceptEdits', planMode: false })).toBe(
            'accept-edits',
        );
        expect(antigravityMode({ permissionMode: 'auto', planMode: false })).toBe('auto');
        expect(antigravityMode({ permissionMode: 'fullAccess', planMode: false })).toBe('default');
        expect(antigravityMode({ permissionMode: 'auto', planMode: true })).toBe('plan');
    });

    it('reads a reported mode back, keeping full access for a process launched with it', () => {
        const current = { permissionMode: 'acceptEdits' as const, planMode: false };
        expect(antigravityPermission('plan', current, false)).toEqual({
            permissionMode: 'acceptEdits',
            planMode: true,
        });
        expect(antigravityPermission('auto', current, false)).toEqual({
            permissionMode: 'auto',
            planMode: false,
        });
        expect(antigravityPermission('default', current, true)).toEqual({
            permissionMode: 'fullAccess',
            planMode: false,
        });
        expect(antigravityPermission('unknown-mode', current, false)).toBeUndefined();
    });
});

describe('antigravityProposedPlan', () => {
    const call = (rawInput: Record<string, unknown>): AcpToolCall => ({
        id: 'call-1',
        toolName: 'write_file',
        title: 'File plan.md',
        kind: 'edit',
        status: 'completed',
        rawInput,
        content: [],
    });

    it('reads the plan artifact a feedback request carries', () => {
        expect(
            antigravityProposedPlan(
                call({
                    Content: '# Plan\n\n1. Append world\n',
                    ArtifactMetadata: { RequestFeedback: true, UserFacing: true },
                }),
            ),
        ).toBe('# Plan\n\n1. Append world');
    });

    it('ignores an ordinary file write', () => {
        expect(
            antigravityProposedPlan(call({ Content: 'world\n', Path: '/tmp/hello.txt' })),
        ).toBeUndefined();
    });
});

describe('antigravityUsageLimitError', () => {
    const now = 1_000_000;

    it('recognizes a used-up quota but not other failures', () => {
        expect(
            antigravityUsageLimitError('You have exhausted your quota on this model.', now),
        ).toEqual({
            window: 'unknown',
        });
        expect(antigravityUsageLimitError('429 RESOURCE_EXHAUSTED', now)).toEqual({
            window: 'unknown',
        });
        expect(antigravityUsageLimitError('connection reset', now)).toBeUndefined();
    });

    it('reads the reset from the subscription quota message', () => {
        expect(
            antigravityUsageLimitError(
                'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h21m53s.',
                now,
            ),
        ).toEqual({ window: 'unknown', resetsAt: now + ((2 * 60 + 21) * 60 + 53) * 1000 });
    });

    it.each([
        ['45m0s', 45 * 60_000],
        ['1.5s', 1500],
        ['500ms', 500],
        ['3d', 3 * 86_400_000],
        ['1d 2h', (24 + 2) * 3_600_000],
    ])('reads the duration %s', (duration, ms) => {
        expect(
            antigravityUsageLimitError(`Individual quota reached. Resets in ${duration}.`, now),
        ).toEqual({
            window: 'unknown',
            resetsAt: now + ms,
        });
    });

    it('reads resets after phrasing, expanded quota phrases, and credits exhaustion without fake resets', () => {
        expect(
            antigravityUsageLimitError(
                'Third-party usage limit reached. Quota will reset after 45m.',
                now,
            ),
        ).toEqual({ window: 'unknown', resetsAt: now + 45 * 60_000 });
        expect(
            antigravityUsageLimitError('You have exhausted your capacity on this model.', now),
        ).toEqual({ window: 'unknown' });
        expect(
            antigravityUsageLimitError(
                'AI credits balance is too low to continue. Resets in 2h.',
                now,
            ),
        ).toEqual({ window: 'unknown' });
        expect(
            antigravityUsageLimitError('Context window quota exceeded for this prompt.', now),
        ).toBeUndefined();
    });

    it('leaves the reset unknown when the duration does not parse', () => {
        expect(antigravityUsageLimitError('Individual quota reached. Resets in 3w.', now)).toEqual({
            window: 'unknown',
        });
    });
});

describe('AcpUpdates replay for Antigravity', () => {
    it('settles every replayed turn as completed, since agy reports no turn ends', () => {
        const updates = new AcpUpdates({
            apply: () => {},
            activeTurnId: () => {},
            presentation: antigravityToolPresentation,
        });
        updates.beginReplay();
        const text = (value: string) => ({ content: { type: 'text', text: value } });
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('first') });
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('One.') });
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('second') });
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('Two.') });
        const turns = updates
            .endReplay(true, 'completed')
            .flatMap((operation) =>
                operation.op === 'state' ? (operation.state.turns ?? []) : [],
            );
        expect(turns.map((turn) => turn.status)).toEqual(['completed', 'completed']);
    });

    it('keeps the automatic continuation after a usage limit hidden', () => {
        const updates = new AcpUpdates({
            apply: () => {},
            activeTurnId: () => {},
            presentation: antigravityToolPresentation,
        });
        updates.beginReplay();
        const text = (value: string) => ({ content: { type: 'text', text: value } });
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('first') });
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('One.') });
        updates.onSessionUpdate({
            sessionUpdate: 'user_message_chunk',
            ...text(USAGE_LIMIT_CONTINUE_PROMPT),
        });
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('Two.') });
        updates.onSessionUpdate({
            sessionUpdate: 'user_message_chunk',
            ...text(NETWORK_ERROR_CONTINUE_PROMPT),
        });
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('Three.') });
        const operations = updates.endReplay(true, 'completed');
        const items = operations.flatMap((operation) =>
            operation.op === 'state' ? [] : operation.op === 'upsertItem' ? [operation.item] : [],
        );
        const turns = operations.flatMap((operation) =>
            operation.op === 'state' ? (operation.state.turns ?? []) : [],
        );
        expect(turns).toHaveLength(3);
        expect(
            items.filter((item) => item.type === 'userMessage').map((item) => item.text),
        ).toEqual(['first']);
        expect(
            items.filter((item) => item.type === 'agentMessage').map((item) => item.turnId),
        ).toEqual([turns[0].id, turns[1].id, turns[2].id]);
    });
});

describe('antigravitySystemPromptMeta', () => {
    const advertised = {
        agentCapabilities: {
            _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
        },
    };

    it('appends the instructions when agy advertises system prompt appending', () => {
        expect(antigravitySystemPromptMeta(advertised, 'Reply in haiku.')).toEqual({
            antigravity: { systemPrompt: { append: 'Reply in haiku.' } },
        });
    });

    it.each([
        ['no instructions', advertised, undefined],
        ['no advertised capability', { agentCapabilities: {} }, 'Reply in haiku.'],
        [
            'the capability turned off',
            { agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: false } } } } },
            'Reply in haiku.',
        ],
    ])('adds nothing with %s', (_case, initialized, instructions) => {
        expect(antigravitySystemPromptMeta(initialized, instructions)).toBeUndefined();
    });
});

describe('antigravityInBandError', () => {
    const message = (id: string, text: string) => ({
        id,
        turnId: 't1',
        type: 'agentMessage' as const,
        text,
        streaming: false,
    });

    it('promotes a sole warning chunk unconditionally', () => {
        expect(
            antigravityInBandError([
                message('m1', '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n'),
            ]),
        ).toBe('NOT_FOUND (code 404): Requested entity was not found.');
        expect(
            antigravityInBandError([
                message(
                    'm1',
                    '\n⚠️ There was a network issue connecting to the server, please try again.\n',
                ),
            ]),
        ).toBe('There was a network issue connecting to the server, please try again.');
    });

    it('promotes a trailing fatal warning after partial reply text, but leaves ordinary warnings untouched', () => {
        expect(
            antigravityInBandError([
                message(
                    'm1',
                    'Starting work...\n⚠ agent executor error: unknown model key foo: model not found\n',
                ),
            ]),
        ).toBe('agent executor error: unknown model key foo: model not found');
        expect(
            antigravityInBandError([
                message('m1', 'Summary:\n⚠ Be sure to review the migration before running it.\n'),
            ]),
        ).toBeUndefined();
    });

    it('promotes a standalone fatal or quota warning message after earlier messages and tool calls', () => {
        expect(
            antigravityInBandError([
                message('m1', 'Starting work and reading skills.'),
                {
                    id: 'tool-1',
                    turnId: 't1',
                    type: 'fileChange',
                    status: 'completed',
                    changes: [{ path: 'src/app.ts', kind: 'update', diff: '' }],
                },
                message(
                    'm2',
                    '\n⚠ There was a network issue connecting to the server, please try again.\n',
                ),
            ]),
        ).toBe('There was a network issue connecting to the server, please try again.');
        expect(
            antigravityInBandError([
                message('m1', 'Starting work.'),
                message('m2', '\n⚠ You have exhausted your quota on this model.\n'),
            ]),
        ).toBe('You have exhausted your quota on this model.');
        expect(
            antigravityInBandError([
                message('m1', 'Starting work.'),
                message('m2', '\n⚠ Remember to review the migration before running it.\n'),
            ]),
        ).toBeUndefined();
    });

    it('leaves warnings followed by a real reply untouched', () => {
        expect(
            antigravityInBandError([
                message('m1', '\n⚠ Temporary warning\n'),
                message('m2', 'All done.'),
            ]),
        ).toBeUndefined();
    });

    it('promotes trailing plan model not specified errors after partial output', () => {
        expect(
            antigravityInBandError([
                message(
                    'm1',
                    'Starting...\n⚠ failed to construct executor: plan model not specified; you must specify a valid model',
                ),
            ]),
        ).toBe(
            'failed to construct executor: plan model not specified; you must specify a valid model',
        );
    });
});

describe('isAntigravityUnknownModelIdError', () => {
    it('matches Unknown model ID errors for the target model and excludes placeholders', () => {
        expect(
            isAntigravityUnknownModelIdError('Unknown model ID: gemini-4-neon', 'gemini-4-neon'),
        ).toBe(true);
        expect(
            isAntigravityUnknownModelIdError(
                'Invalid params: Unknown model ID: gemini-4-neon-high.',
                'gemini-4-neon',
            ),
        ).toBe(true);
        expect(
            isAntigravityUnknownModelIdError(
                'Unknown model ID: claude-opus-4-6:low',
                'claude-opus-4-6',
            ),
        ).toBe(true);
        expect(
            isAntigravityUnknownModelIdError('Unknown model ID: gemini-4-neon2', 'gemini-4-neon'),
        ).toBe(false);
        expect(
            isAntigravityUnknownModelIdError(
                'Unknown model ID: MODEL_PLACEHOLDER_M532',
                'MODEL_PLACEHOLDER_M532',
            ),
        ).toBe(false);
    });
});

describe('antigravityConfigState models refresh', () => {
    it('includes updated models when configOptions carry model choices', () => {
        const state = antigravityConfigState([
            {
                id: 'model',
                currentValue: 'gemini-4-neon',
                options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
            },
            {
                id: 'thought_level',
                currentValue: 'high',
                options: [
                    { value: 'low', name: 'Low' },
                    { value: 'high', name: 'High' },
                ],
            },
        ]);
        expect(state).toMatchObject({
            model: 'gemini-4-neon',
            effort: 'high',
            models: [
                {
                    id: 'gemini-4-neon',
                    displayName: 'Gemini 4 Neon',
                    efforts: ['low', 'high'],
                    defaultEffort: 'high',
                },
            ],
        });
    });

    it('derives per-model thinking levels from models.availableModels so unlevelled models stay empty', () => {
        const efforts = extractAntigravityModelEfforts({
            models: {
                availableModels: [
                    { modelId: 'gemini-4-neon-low', name: 'Gemini Neon (Low)' },
                    { modelId: 'gemini-4-neon-high', name: 'Gemini Neon (High)' },
                    { modelId: 'gemini-4-neon-xhigh', name: 'Gemini Neon (XHigh)' },
                    { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
                    { modelId: 'claude-opus-5-5:high', name: 'Claude Opus 5.5 (High)' },
                ],
            },
        });
        const models = antigravityModels(
            [
                {
                    id: 'model',
                    currentValue: 'gemini-4-neon',
                    options: [
                        { value: 'gemini-4-neon', name: 'Gemini Neon' },
                        { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
                        { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
                    ],
                },
                {
                    id: 'thought_level',
                    currentValue: 'high',
                    options: [
                        { value: 'low', name: 'Low' },
                        { value: 'high', name: 'High' },
                        { value: 'xhigh', name: 'XHigh' },
                    ],
                },
            ],
            efforts,
        );
        expect(models).toEqual([
            {
                id: 'gemini-4-neon',
                displayName: 'Gemini Neon',
                efforts: ['low', 'high', 'xhigh'],
                defaultEffort: 'high',
            },
            {
                id: 'gemini-pro-orchestrator-neon',
                displayName: 'Orchestrator (Neon)',
                efforts: [],
            },
            {
                id: 'claude-opus-5-5',
                displayName: 'Claude Opus 5.5',
                efforts: ['high'],
            },
        ]);
    });
});

describe('Antigravity ACP commands and error classification', () => {
    it('withholds /logout and disambiguates native /goal in available commands', () => {
        expect(
            antigravityCommands([
                { name: 'logout', description: 'Sign out' },
                {
                    name: 'goal',
                    description: 'Run until the specified goal is completely finished.',
                },
                { name: 'compact', description: 'Compact' },
            ]),
        ).toEqual([
            {
                name: 'goal',
                description: 'Run until the specified goal is completely finished.',
                goal: true,
            },
            { name: 'compact', description: 'Compact' },
        ]);

        // Duplicate goal commands (custom skill alongside built-in) are not tagged as native goal.
        expect(
            antigravityCommands([
                {
                    name: 'goal',
                    description: 'Run until the specified goal is completely finished.',
                },
                { name: 'goal', description: 'Custom team goal skill' },
            ]),
        ).toEqual([
            { name: 'goal', description: 'Run until the specified goal is completely finished.' },
        ]);
    });

    it('ignores retry notices, ignores backtick-quoted warnings, and detects no-op compaction', () => {
        const message = (text: string) => ({
            id: 'm1',
            turnId: 't1',
            type: 'agentMessage' as const,
            text,
            streaming: false,
        });
        expect(
            antigravityInBandError([message('\n⚠ Model produced invalid output.\n')]),
        ).toBeUndefined();
        expect(
            antigravityInBandError([
                message('\n⚠ Model produced invalid output.\nHere is the real answer.\n'),
            ]),
        ).toBeUndefined();
        expect(
            antigravityInBandError([
                message('\n⚠ Model produced invalid output.\n⚠ PERMISSION_DENIED (code 403): no'),
            ]),
        ).toBe('PERMISSION_DENIED (code 403): no');
        expect(
            antigravityInBandError([
                message('Checked parser:\n⚠ `request failed (code 500)` is handled'),
            ]),
        ).toBeUndefined();
        expect(
            antigravityInBandError([
                message('Working...\n⚠ PERMISSION_DENIED (code 403): access denied'),
            ]),
        ).toBe('PERMISSION_DENIED (code 403): access denied');
        expect(isAntigravityNoOpCompaction([message('Nothing to compact.')])).toBe(true);
        expect(isAntigravityNoOpCompaction([message('Compacted.')])).toBe(false);
    });
});
