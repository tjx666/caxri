import type { AgentChatItem, AgentChatPatchOperation, ServerEvent } from '@caxri/protocol';
import { applyAgentChatOperation, emptyAgentChatSnapshot } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { describe, expect, it, vi } from 'vitest';

import { carryAnsweredNotices, ChatProjection } from '../chat-projection';
import { stampNewItems, stampStoppedTurns } from '../stamps/item-stamps';

const NOW = 1_700_000_000_000;

describe('stampNewItems', () => {
    it('dates an item the first time it reaches the projection, and only then', () => {
        const snapshot = applyAgentChatOperation(emptyAgentChatSnapshot('terminal-1'), {
            op: 'upsertItem',
            item: { id: 'old', type: 'agentMessage', text: 'Hi', streaming: false, createdAt: 1 },
        });
        const operations: AgentChatPatchOperation[] = [
            {
                op: 'upsertItem',
                item: { id: 'old', type: 'agentMessage', text: 'Hi!', streaming: false },
            },
            { op: 'upsertItem', item: { id: 'new', type: 'userMessage', text: 'Go' } },
            { op: 'upsertItem', item: { id: 'new', type: 'userMessage', text: 'Go on' } },
        ];
        const stamped = stampNewItems(snapshot, operations, NOW);
        expect(
            stamped.map((operation) => operation.op === 'upsertItem' && operation.item.createdAt),
        ).toEqual([undefined, NOW, undefined]);
    });

    it('keeps a provider-recorded time and leaves a history replay undated', () => {
        const snapshot = emptyAgentChatSnapshot('terminal-1');
        const recorded: AgentChatPatchOperation[] = [
            { op: 'upsertItem', item: { id: 'a', type: 'userMessage', text: 'Hi', createdAt: 5 } },
        ];
        expect(stampNewItems(snapshot, recorded, NOW)).toBe(recorded);
        const replay: AgentChatPatchOperation[] = [
            { op: 'reset' },
            { op: 'upsertItem', item: { id: 'b', type: 'userMessage', text: 'Earlier' } },
        ];
        expect(stampNewItems(snapshot, replay, NOW)).toBe(replay);
    });
});

describe('carryAnsweredNotices', () => {
    const answered: AgentChatItem = {
        id: 'answer:request-1',
        turnId: 't1',
        type: 'notice',
        kind: 'answered',
        message: 'Color: Blue',
        createdAt: 7,
    };
    const ids = (operations: readonly AgentChatPatchOperation[]) =>
        operations.map((operation) =>
            operation.op === 'upsertItem' ? operation.item.id : operation.op,
        );

    it('puts the notice back after the item it followed when a replay rebuilds its turn', () => {
        const previous: AgentChatItem[] = [
            { id: 'u1', turnId: 't1', type: 'userMessage', text: 'ask me' },
            { id: 'tool1', turnId: 't1', type: 'agentMessage', text: 'Asking', streaming: false },
            answered,
            { id: 'a1', turnId: 't1', type: 'agentMessage', text: 'Blue.', streaming: false },
        ];
        const replay: AgentChatPatchOperation[] = [
            { op: 'reset' },
            { op: 'upsertItem', item: previous[0] },
            { op: 'upsertItem', item: previous[1] },
            { op: 'upsertItem', item: previous[3] },
            { op: 'state', state: { turns: [{ id: 't1', status: 'completed' }] } },
        ];
        const carried = carryAnsweredNotices(previous, replay);
        expect(ids(carried)).toEqual(['reset', 'u1', 'tool1', 'answer:request-1', 'a1', 'state']);
        expect(carried[3]).toEqual({ op: 'upsertItem', item: answered });
    });

    it("falls back to its turn's first item when the replay renamed the item it followed", () => {
        const previous: AgentChatItem[] = [
            { id: 'local-u1', turnId: 't1', type: 'userMessage', text: 'ask me' },
            answered,
        ];
        const replay: AgentChatPatchOperation[] = [
            { op: 'reset' },
            {
                op: 'upsertItem',
                item: { id: 'u1', turnId: 't1', type: 'userMessage', text: 'ask me' },
            },
            {
                op: 'upsertItem',
                item: {
                    id: 'a1',
                    turnId: 't1',
                    type: 'agentMessage',
                    text: 'Blue.',
                    streaming: false,
                },
            },
        ];
        expect(ids(carryAnsweredNotices(previous, replay))).toEqual([
            'reset',
            'u1',
            'answer:request-1',
            'a1',
        ]);
    });

    it('drops the notice of a turn the replay no longer holds and leaves live batches alone', () => {
        const replay: AgentChatPatchOperation[] = [
            { op: 'reset' },
            { op: 'upsertItem', item: { id: 'u2', turnId: 't2', type: 'userMessage', text: 'Hi' } },
        ];
        expect(carryAnsweredNotices([answered], replay)).toBe(replay);
        const live: AgentChatPatchOperation[] = [
            { op: 'upsertItem', item: { id: 'u1', turnId: 't1', type: 'userMessage', text: 'Hi' } },
        ];
        expect(carryAnsweredNotices([answered], live)).toBe(live);
    });
});

describe('stampStoppedTurns', () => {
    const stops = new Map([['turn-1', 'user' as const]]);

    it('names who stopped a turn once it arrives interrupted, also in a replay', () => {
        const [state] = stampStoppedTurns(
            [
                {
                    op: 'state',
                    state: {
                        turns: [
                            { id: 'turn-1', status: 'interrupted', durationMs: 67_000 },
                            { id: 'turn-2', status: 'interrupted' },
                        ],
                    },
                },
            ],
            stops,
        );
        expect(state).toEqual({
            op: 'state',
            state: {
                turns: [
                    { id: 'turn-1', status: 'interrupted', durationMs: 67_000, stoppedBy: 'user' },
                    { id: 'turn-2', status: 'interrupted' },
                ],
            },
        });
    });

    it('leaves a turn that finished anyway unlabeled', () => {
        const operations: AgentChatPatchOperation[] = [
            { op: 'state', state: { turns: [{ id: 'turn-1', status: 'completed' }] } },
        ];
        expect(stampStoppedTurns(operations, stops)[0]).toBe(operations[0]);
    });
});

describe('ChatProjection history replay', () => {
    const message = (id: string): AgentChatPatchOperation => ({
        op: 'upsertItem',
        item: { id, type: 'agentMessage', text: id, streaming: false },
    });
    const projection = () =>
        new ChatProjection({
            terminalId: 'terminal-1',
            revision: 0,
            taskRevisionFloors: new Map(),
            logger: { write: () => {} } as unknown as StructuredLogger,
            send: () => {},
            onChange: () => {},
            delegatedTask: () => ({}),
        });

    it('keeps the historyId when a resumed Chat replays the history it already held', () => {
        const chat = projection();
        chat.apply([{ op: 'reset' }, message('a'), message('b')]);
        const { historyId } = chat.snapshot;
        chat.apply([{ op: 'reset' }, message('a'), message('b')]);
        expect(chat.snapshot.historyId).toBe(historyId);
        chat.apply([{ op: 'reset' }, message('a')]);
        expect(chat.snapshot.historyId).not.toBe(historyId);
    });
});

describe('ChatProjection flush timing', () => {
    const createHarness = () => {
        const calls: string[] = [];
        const events: ServerEvent[] = [];
        const chat = new ChatProjection({
            terminalId: 'terminal-1',
            revision: 0,
            taskRevisionFloors: new Map(),
            logger: { write: () => {} } as unknown as StructuredLogger,
            send: (event) => {
                calls.push(event.event);
                events.push(event);
            },
            onChange: () => {
                calls.push('onChange');
            },
            delegatedTask: () => ({}),
        });
        return { calls, chat, events };
    };

    it('keeps streaming text deltas batched until flushed', () => {
        vi.useFakeTimers();
        try {
            const { calls, chat, events } = createHarness();
            chat.apply([{ op: 'state', state: { activeTurnId: 'turn-1' } }]);
            calls.length = 0;
            events.length = 0;

            chat.apply([
                {
                    op: 'upsertItem',
                    item: {
                        id: 'm1',
                        turnId: 'turn-1',
                        type: 'agentMessage',
                        text: 'Hel',
                        streaming: true,
                    },
                },
            ]);
            chat.apply([{ op: 'appendText', itemId: 'm1', delta: 'lo' }]);

            expect(events).toHaveLength(0);
            expect(calls).toEqual(['onChange', 'onChange']);

            vi.advanceTimersByTime(16);
            expect(events).toHaveLength(1);
            expect(events[0]?.event).toBe('agentChat.patch');
        } finally {
            vi.useRealTimers();
        }
    });

    it('flushes lifecycle transitions synchronously before onChange', () => {
        vi.useFakeTimers();
        try {
            const { calls, chat } = createHarness();

            chat.apply([{ op: 'state', state: { activeTurnId: 'turn-1' } }]);
            expect(calls).toEqual(['agentChat.patch', 'onChange']);

            calls.length = 0;
            chat.apply([{ op: 'state', state: { activeTurnId: null } }]);
            expect(calls).toEqual(['agentChat.patch', 'onChange']);

            calls.length = 0;
            chat.apply([{ op: 'state', state: { status: 'ready' } }]);
            expect(calls).toEqual(['agentChat.patch', 'onChange']);

            calls.length = 0;
            chat.apply([
                {
                    op: 'state',
                    state: {
                        requests: [
                            {
                                id: 'req-1',
                                kind: 'command',
                                command: 'echo ok',
                            },
                        ],
                    },
                },
            ]);
            expect(calls).toEqual(['agentChat.patch', 'onChange']);

            calls.length = 0;
            chat.apply([
                {
                    op: 'upsertItem',
                    item: {
                        id: 'turn-1:error',
                        turnId: 'turn-1',
                        type: 'notice',
                        kind: 'error',
                        message: 'Limit reached',
                    },
                },
            ]);
            expect(calls).toEqual(['agentChat.patch', 'onChange']);

            calls.length = 0;
            chat.apply([
                {
                    op: 'state',
                    state: {
                        usageGuard: {
                            provider: 'codex',
                            window: 'weekly',
                            usedPercent: 100,
                            resetsAt: 1_800_000_000_000,
                            handoff: 'available',
                        },
                    },
                },
            ]);
            expect(calls).toEqual(['agentChat.patch', 'onChange']);

            calls.length = 0;
            chat.apply([{ op: 'state', state: { usageGuard: null } }]);
            expect(calls).toEqual(['agentChat.patch', 'onChange']);

            calls.length = 0;
            chat.apply([{ op: 'reset' }]);
            expect(calls).toEqual(['agentChat.patch', 'onChange']);
        } finally {
            vi.useRealTimers();
        }
    });
});
