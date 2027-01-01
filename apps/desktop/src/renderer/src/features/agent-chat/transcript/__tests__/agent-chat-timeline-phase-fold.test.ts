import type { AgentChatItem } from '@caxri/protocol';
import { agentChatTurnLabel } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import type { AgentChatTimelineEntry } from '../agent-chat-timeline';
import { buildAgentChatTimeline } from '../agent-chat-timeline';

const command = (id: string, turnId = 't1'): AgentChatItem => ({
    id,
    turnId,
    type: 'command',
    command: `echo ${id}`,
    output: '',
    status: 'completed',
});

const thought = (id: string, turnId = 't1'): AgentChatItem => ({
    id,
    turnId,
    type: 'reasoning',
    text: `Thinking ${id}`,
    streaming: false,
});

const shape = (entries: readonly AgentChatTimelineEntry[]): unknown[] =>
    entries.map((entry) => {
        if (entry.kind === 'item') return entry.item.id;
        if (entry.kind === 'turn') return { [agentChatTurnLabel(entry)]: shape(entry.entries) };
        if (entry.kind === 'work') return entry.items.map((item) => item.id);
        return entry.id;
    });

describe('intermediate phase replies and steer thoughts in Desktop timeline', () => {
    it('folds the opening steer thought once a substantive reply answers the steered segment', () => {
        const items: AgentChatItem[] = [
            { id: 'u1', turnId: 't1', type: 'userMessage', text: 'Check docs' },
            {
                id: 'u2',
                turnId: 't1',
                type: 'userMessage',
                text: 'Did you mention tooltips?',
                delivery: 'steered',
            },
            thought('r1'),
            command('c2'),
            {
                id: 'a1',
                turnId: 't1',
                type: 'agentMessage',
                text: 'Tooltips are covered.\n\nSee section two.',
                streaming: false,
            },
        ];
        const timeline = buildAgentChatTimeline(
            items,
            [{ id: 't1', status: 'completed', startedAt: 0, durationMs: 2_000 }],
            undefined,
        );
        const steerReplies = timeline.flatMap((entry) =>
            entry.kind === 'work' && entry.isSteerReply ? [entry.items.map((item) => item.id)] : [],
        );
        const fold = timeline.find((entry) => entry.kind === 'turn' && entry.entries.length > 0);

        expect(steerReplies).toEqual([]);
        expect(fold?.kind === 'turn' && shape(fold.entries)).toEqual([['r1', 'c2']]);
    });

    it('splits a finished turn around a kept phase reply with distinct fold ids, timing, and single metrics', () => {
        const phaseReply: AgentChatItem = {
            id: 'a1',
            turnId: 't1',
            type: 'agentMessage',
            text: `Waiting on sign-in.\n\n${'Approve the browser prompt so I can finish collecting the overnight metrics and post the summary. '.repeat(2)}`,
            streaming: false,
            createdAt: 4_000,
        };
        const finalReply: AgentChatItem = {
            id: 'a2',
            turnId: 't1',
            type: 'agentMessage',
            text: 'Done.\n\nSummary posted.',
            streaming: false,
        };
        const timeline = buildAgentChatTimeline(
            [
                { id: 'u1', turnId: 't1', type: 'userMessage', text: 'Run overnight check' },
                command('c1'),
                phaseReply,
                thought('r2'),
                command('c2'),
                finalReply,
            ],
            [
                {
                    id: 't1',
                    status: 'completed',
                    startedAt: 1_000,
                    durationMs: 9_000,
                    metrics: { outputTokens: 120, totalTokens: 420 },
                },
            ],
            undefined,
        );
        expect(shape(timeline)).toEqual([
            'u1',
            { 'Worked for 3s': [['c1']] },
            'a1',
            { 'Worked for 6s': [['r2', 'c2']] },
            'a2',
        ]);
        const folds = timeline.filter((entry) => entry.kind === 'turn');
        expect(folds.map((entry) => entry.id)).toEqual(['turn:t1', 'turn:t1:1']);
        expect(folds[0]?.metrics).toBeUndefined();
        expect(folds[1]?.metrics).toEqual({ outputTokens: 120, totalTokens: 420 });
        const messages = timeline.flatMap((entry) =>
            entry.kind === 'item' && entry.item.type === 'agentMessage'
                ? [{ id: entry.item.id, final: entry.isFinalReply }]
                : [],
        );
        expect(messages).toEqual([
            { id: 'a1', final: undefined },
            { id: 'a2', final: true },
        ]);
    });
});
