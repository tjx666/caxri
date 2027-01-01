import type { AgentChatItem } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { buildAgentChatTimeline } from '../agent-chat-timeline';
import { agentChatRunningTurnIds, holdEndedTurnsOpen } from '../agent-chat-turn-expansion';

const command = (id: string): AgentChatItem => ({
    id,
    turnId: 't1',
    type: 'command',
    command: `echo ${id}`,
    output: '',
    status: 'completed',
});

describe('holdEndedTurnsOpen', () => {
    const turn = (status: 'completed' | 'running') => ({
        id: 't1',
        status,
        startedAt: 1,
    });
    const longReply: AgentChatItem = {
        id: 'a1',
        turnId: 't1',
        type: 'agentMessage',
        text: 'Done.\n\nThe tests pass.',
        streaming: false,
    };
    const running = { activeTurnId: 't1', items: [], turns: [turn('running')] };
    const ended = {
        activeTurnId: undefined,
        items: [
            { id: 'u1', turnId: 't1', type: 'userMessage' as const, text: 'Go' },
            command('c1'),
            longReply,
        ],
        turns: [turn('completed')],
    };
    const none = new Set<string>();

    it('lists the active and running turns', () => {
        expect([...agentChatRunningTurnIds(running)]).toEqual(['t1']);
        expect([...agentChatRunningTurnIds(ended)]).toEqual([]);
    });

    it('keeps a turn open that ends under a reader who is not following', () => {
        const held = holdEndedTurnsOpen(none, new Set(['t1']), ended, false);
        expect(held.has('t1')).toBe(true);
        // The fold row then draws expanded.
        expect(held).not.toBe(none);
    });

    it('keeps every fold open that steered messages split the ended turn into', () => {
        const items: AgentChatItem[] = [
            { id: 'u1', turnId: 't1', type: 'userMessage', text: 'Go' },
            command('c1'),
            { id: 'u2', turnId: 't1', type: 'userMessage', text: 'Also', delivery: 'steered' },
            command('c2'),
        ];
        const held = holdEndedTurnsOpen(none, new Set(['t1']), { ...ended, items }, false);
        // The closing fold has no reply, so it is already open by default and needs no key.
        expect([...held]).toEqual(['t1']);
        expect(
            buildAgentChatTimeline({ items, turns: [turn('completed')] }, held).map(
                (entry) => entry.id,
            ),
        ).toEqual(['u1', 'turn:t1', 'work:c1', 'u2', 'turn:t1:1', 'work:c2']);
    });

    it('keeps every fold open when a kept intermediate reply splits the ended turn', () => {
        const phaseReply: AgentChatItem = {
            id: 'a1',
            turnId: 't1',
            type: 'agentMessage',
            text: `Waiting on sign-in.\n\n${'Approve the browser prompt so I can resume collecting the overnight results and write the final report. '.repeat(2)}`,
            streaming: false,
        };
        const items: AgentChatItem[] = [
            { id: 'u1', turnId: 't1', type: 'userMessage', text: 'Go' },
            command('c1'),
            phaseReply,
            { id: 'r2', turnId: 't1', type: 'reasoning', text: 'Resuming', streaming: false },
            command('c2'),
            { ...longReply, id: 'a2' },
        ];
        const held = holdEndedTurnsOpen(none, new Set(['t1']), { ...ended, items }, false);
        expect([...held]).toEqual(['t1', 't1:1']);
        expect(
            buildAgentChatTimeline({ items, turns: [turn('completed')] }, held).map(
                (entry) => entry.id,
            ),
        ).toEqual([
            'u1',
            'turn:t1',
            'work:c1',
            'a1',
            'turn:t1:1',
            'work:r2',
            'a2',
            'reply-actions:t1',
        ]);
    });

    it('folds the turn as usual for a reader following the end', () => {
        expect(holdEndedTurnsOpen(none, new Set(['t1']), ended, true)).toBe(none);
    });

    it('does nothing while the turn still runs or when it was not running before', () => {
        expect(holdEndedTurnsOpen(none, new Set(['t1']), running, false)).toBe(none);
        expect(holdEndedTurnsOpen(none, none, ended, false)).toBe(none);
    });
});
