import type { AgentChatItem } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { buildAgentChatTimeline } from '../agent-chat-timeline';

const command = (id: string, status: 'completed' | 'running'): AgentChatItem => ({
    id,
    turnId: 't1',
    type: 'command',
    command: `echo ${id}`,
    output: '',
    status,
});

describe('agentChatWorkEntries', () => {
    it('shows a settled lone call as its own row instead of a one-call summary', () => {
        const [work] = buildAgentChatTimeline({
            items: [
                command('c1', 'completed'),
                {
                    id: 'a1',
                    turnId: 't1',
                    type: 'agentMessage',
                    text: 'Checked.',
                    streaming: false,
                },
            ],
            turns: [{ id: 't1', status: 'running' }],
            activeTurnId: 't1',
        });
        if (work.kind !== 'work') throw new Error('expected a work entry');
        expect(work.isOpen).toBeUndefined();
        expect(work.summarized).toEqual([]);
        expect(work.rows.map((item) => item.id)).toEqual(['c1']);
    });

    it('merges back-to-back thoughts into one row titled by the latest', () => {
        const thought = (id: string, text: string): AgentChatItem => ({
            id,
            turnId: 't1',
            type: 'reasoning',
            text,
            streaming: false,
        });
        const [work] = buildAgentChatTimeline({
            items: [
                thought('r1', '**Reading**'),
                thought('r2', '**Planning**'),
                command('c1', 'completed'),
                { id: 'a1', turnId: 't1', type: 'agentMessage', text: 'Done.', streaming: false },
            ],
            turns: [{ id: 't1', status: 'running' }],
            activeTurnId: 't1',
        });
        if (work.kind !== 'work') throw new Error('expected a work entry');
        expect(work.summarized).toHaveLength(2);
        expect(work.summarized[0]).toMatchObject({ type: 'reasoning' });
        expect(work.summarized[0]?.type === 'reasoning' && work.summarized[0].text).toContain(
            'Planning',
        );
    });

    it('keeps the thought answering a steered message out of the tool calls after it, marked to show open', () => {
        const items: AgentChatItem[] = [
            { id: 'u1', turnId: 't1', type: 'userMessage', text: 'Start.' },
            command('c1', 'completed'),
            {
                id: 'u2',
                turnId: 't1',
                type: 'userMessage',
                text: 'Is WebView slower?',
                delivery: 'steered',
            },
            {
                id: 'r1',
                turnId: 't1',
                type: 'reasoning',
                text: 'Yes, it costs memory.',
                streaming: false,
            },
            command('c2', 'completed'),
            command('c3', 'running'),
        ];
        const work = (entries: ReturnType<typeof buildAgentChatTimeline>) =>
            entries.flatMap((entry) =>
                entry.kind === 'work'
                    ? [
                          {
                              ids: [...entry.summarized, ...entry.rows].map((item) => item.id),
                              isSteerReply: entry.isSteerReply === true,
                          },
                      ]
                    : [],
            );

        expect(
            work(
                buildAgentChatTimeline({
                    items,
                    turns: [{ id: 't1', status: 'running' }],
                    activeTurnId: 't1',
                }),
            ),
        ).toEqual([
            { ids: ['c1'], isSteerReply: false },
            { ids: ['r1'], isSteerReply: true },
            { ids: ['c2', 'c3'], isSteerReply: false },
        ]);

        const finishedBrief = buildAgentChatTimeline(
            {
                items: [
                    ...items.slice(0, -1),
                    {
                        id: 'a1',
                        turnId: 't1',
                        type: 'agentMessage',
                        text: 'Done.',
                        streaming: false,
                    },
                ],
                turns: [{ id: 't1', status: 'completed' }],
            },
            new Set(['t1:1']),
        );
        expect(work(finishedBrief)).toEqual([{ ids: ['r1'], isSteerReply: true }]);

        const finishedAnswered = buildAgentChatTimeline({
            items: [
                ...items.slice(0, -1),
                {
                    id: 'a1',
                    turnId: 't1',
                    type: 'agentMessage',
                    text: 'Done.\n\nThe tests pass.',
                    streaming: false,
                },
            ],
            turns: [{ id: 't1', status: 'completed' }],
        });
        expect(work(finishedAnswered)).toEqual([]);
    });

    it('folds subagents, workflows, and background shells into a multi-item summary while keeping a lone settled subagent as its own row', () => {
        const subagent = (
            id: string,
            name: 'Agent' | 'Workflow' | 'spawnAgent',
        ): AgentChatItem => ({
            id,
            turnId: 't1',
            type: 'toolCall',
            name,
            status: 'completed',
        });
        const backgroundShell: AgentChatItem = {
            id: 'bg1',
            turnId: 't1',
            type: 'command',
            command: 'bun run dev',
            output: '',
            status: 'running',
            background: true,
        };
        const [grouped] = buildAgentChatTimeline({
            items: [
                command('c1', 'completed'),
                backgroundShell,
                subagent('s1', 'Agent'),
                subagent('s2', 'spawnAgent'),
                subagent('w1', 'Workflow'),
                { id: 'a1', turnId: 't1', type: 'agentMessage', text: 'Done.', streaming: false },
            ],
            turns: [{ id: 't1', status: 'running' }],
            activeTurnId: 't1',
        });
        if (grouped.kind !== 'work') throw new Error('expected a work entry');
        expect(grouped.summarized.map((item) => item.id)).toEqual(['c1', 'bg1', 's1', 's2', 'w1']);
        expect(grouped.rows).toEqual([]);

        const [lone] = buildAgentChatTimeline({
            items: [
                subagent('s1', 'Agent'),
                { id: 'a1', turnId: 't1', type: 'agentMessage', text: 'Done.', streaming: false },
            ],
            turns: [{ id: 't1', status: 'running' }],
            activeTurnId: 't1',
        });
        if (lone.kind !== 'work') throw new Error('expected a work entry');
        expect(lone.summarized).toEqual([]);
        expect(lone.rows.map((item) => item.id)).toEqual(['s1']);
    });
});
