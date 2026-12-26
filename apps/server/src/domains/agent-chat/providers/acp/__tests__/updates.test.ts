import type { AgentChatCommand, AgentChatPatchOperation } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { grokDisplayText, grokToolPresentation } from '../../grok/items';
import { applyGrokExtensionUpdate } from '../../grok/updates';
import { AcpUpdates } from '../updates';

/**
 * The updates of a Grok Build Chat that applies nothing live, for replay assertions.
 */
function grokUpdates() {
    return new AcpUpdates({
        apply: () => {},
        activeTurnId: () => {},
        presentation: grokToolPresentation,
        displayText: grokDisplayText,
    });
}

function text(value: string) {
    return { content: { type: 'text', text: value } };
}

describe('AcpUpdates replay for Grok Build', () => {
    it('dates replayed items by the frame that first created them', () => {
        const updates = grokUpdates();
        updates.beginReplay();
        updates.setEventTime(1_000);
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('hello') });
        updates.setEventTime(2_000);
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('Hi ') });
        updates.setEventTime(3_000);
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('there') });
        // A frame without a time leaves its item undated rather than guessed.
        updates.setEventTime(undefined);
        updates.onSessionUpdate({ sessionUpdate: 'agent_thought_chunk', ...text('hmm') });
        const operations: AgentChatPatchOperation[] = updates.endReplay(true);
        const items = operations.flatMap((operation) =>
            operation.op === 'upsertItem' ? [operation.item] : [],
        );
        expect(items.map((item) => [item.type, item.createdAt])).toEqual([
            ['userMessage', 1_000],
            ['agentMessage', 2_000],
            ['reasoning', undefined],
        ]);
    });

    it('reads a merged replay frame for a rejected call as declined and a broken one as failed', () => {
        const updates = grokUpdates();
        updates.beginReplay();
        /**
         * Grok Build 1.0.50 replays each tool call as one `tool_call` frame with its final status, no updates.
         */
        const replayedCall = (toolCallId: string, output: string) =>
            updates.onSessionUpdate({
                sessionUpdate: 'tool_call',
                toolCallId,
                title: 'Execute `npm test`',
                kind: 'execute',
                status: 'failed',
                rawInput: { command: 'npm test' },
                content: [{ type: 'content', ...text(output) }],
                _meta: { 'x.ai/tool': { name: 'run_terminal_command' } },
            });
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('run it') });
        replayedCall(
            'call-rejected',
            'User rejected the execution for tool `run_terminal_command`',
        );
        replayedCall('call-broken', 'npm: command not found');
        const items = updates
            .endReplay(true)
            .flatMap((operation) => (operation.op === 'upsertItem' ? [operation.item] : []));
        expect(items.find((item) => item.id === 'call-rejected')).toMatchObject({
            type: 'command',
            status: 'declined',
        });
        expect(items.find((item) => item.id === 'call-broken')).toMatchObject({
            type: 'command',
            status: 'failed',
        });
    });

    it('replays an interjection as a steered message inside its turn and marks a queued prompt', () => {
        const updates = grokUpdates();
        updates.beginReplay();
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('first') });
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('Working. ') });
        // Grok Build 1.0.62 wraps the interjection for the model and keeps what the user typed in `displayText`.
        updates.onSessionUpdate({
            sessionUpdate: 'user_message_chunk',
            content: {
                type: 'text',
                text: 'The user sent a message: also this',
                _meta: { displayText: 'also this' },
            },
        });
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('Done.') });
        applyGrokExtensionUpdate(
            updates,
            {
                sessionUpdate: 'turn_completed',
                prompt_id: '6b1d3a52-1c5e-4f7e-9d0a-2f6c0a1b2c3d',
                stop_reason: 'end_turn',
            },
            () => {},
        );
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('second') });
        applyGrokExtensionUpdate(
            updates,
            {
                sessionUpdate: 'turn_completed',
                prompt_id: '6b1d3a52-1c5e-8c01-9d0a-2f6c0a1b2c3d',
                stop_reason: 'end_turn',
            },
            () => {},
        );
        const operations = updates.endReplay(true);
        const items = operations.flatMap((operation) =>
            operation.op === 'upsertItem' ? [operation.item] : [],
        );
        const turns = operations.flatMap((operation) =>
            operation.op === 'state' ? (operation.state.turns ?? []) : [],
        );
        expect(turns).toHaveLength(2);
        expect(
            items
                .filter((item) => item.type === 'userMessage')
                .map((item) => [item.text, item.delivery, item.turnId]),
        ).toEqual([
            ['first', undefined, turns[0].id],
            ['also this', 'steered', turns[0].id],
            ['second', 'queued', turns[1].id],
        ]);
    });

    it('records image placeholders when user_message_chunk replays image content blocks', () => {
        const updates = grokUpdates();
        updates.beginReplay();
        updates.onSessionUpdate({
            sessionUpdate: 'user_message_chunk',
            ...text('[Image #1] [Image #2] look'),
        });
        updates.onSessionUpdate({
            sessionUpdate: 'user_message_chunk',
            content: { type: 'image', mimeType: 'image/png', data: 'AA==' },
        });
        updates.onSessionUpdate({
            sessionUpdate: 'user_message_chunk',
            content: { type: 'image', mimeType: 'image/jpeg', data: 'BB==' },
        });
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('Seen.') });
        const operations = updates.endReplay(true, 'completed');
        const userMessages = operations.flatMap((operation) =>
            operation.op === 'upsertItem' && operation.item.type === 'userMessage'
                ? [operation.item]
                : [],
        );
        expect(userMessages).toEqual([
            expect.objectContaining({
                id: 'history:1:user',
                text: '[Image #1] [Image #2] look',
                images: [{}, {}],
            }),
        ]);
    });

    it('hides replayed /compact commands from user messages', () => {
        const updates = grokUpdates();
        updates.beginReplay();
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('hello') });
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('Hi.') });
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('/compact') });
        updates.onSessionUpdate({
            sessionUpdate: 'user_message_chunk',
            ...text('/compact focus on tests'),
        });
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('next') });
        const operations = updates.endReplay(true, 'completed');
        const userMessages = operations.flatMap((operation) =>
            operation.op === 'upsertItem' && operation.item.type === 'userMessage'
                ? [operation.item.text]
                : [],
        );
        expect(userMessages).toEqual(['hello', 'next']);
    });

    it('retains the latest available_commands_update during replay and emits it before deferred replay operations', () => {
        const applied: AgentChatPatchOperation[][] = [];
        const onCommands = vi.fn<(commands: readonly AgentChatCommand[]) => void>();
        const updates = new AcpUpdates({
            apply: (operations) => applied.push(operations),
            activeTurnId: () => {},
            presentation: grokToolPresentation,
            displayText: grokDisplayText,
            onCommands,
        });
        updates.beginReplay();
        updates.onSessionUpdate({
            sessionUpdate: 'available_commands_update',
            availableCommands: [{ name: 'goal', description: 'Goal' }],
        });
        updates.onSessionUpdate({
            sessionUpdate: 'available_commands_update',
            availableCommands: [
                { name: 'goal', description: 'Goal' },
                { name: 'compact', description: 'Compact conversation' },
            ],
        });
        expect(applied).toEqual([]);
        expect(onCommands).not.toHaveBeenCalled();

        const operations = updates.endReplay(true, 'completed');
        const stateOperation = operations.find((operation) => operation.op === 'state');
        const expected = [
            { name: 'goal', description: 'Goal' },
            { name: 'compact', description: 'Compact conversation' },
        ];
        expect(applied).toEqual([[{ op: 'state', state: { commands: expected } }]]);
        expect(stateOperation?.state.commands).toBeUndefined();
        expect(onCommands).toHaveBeenCalledTimes(1);
        expect(onCommands).toHaveBeenCalledWith(expected);
    });

    it('discards replayed available_commands_update when replay fails', () => {
        const onCommands = vi.fn<(commands: readonly AgentChatCommand[]) => void>();
        const updates = new AcpUpdates({
            apply: () => {},
            activeTurnId: () => {},
            presentation: grokToolPresentation,
            displayText: grokDisplayText,
            onCommands,
        });
        updates.beginReplay();
        updates.onSessionUpdate({
            sessionUpdate: 'available_commands_update',
            availableCommands: [{ name: 'compact', description: 'Compact conversation' }],
        });
        expect(updates.endReplay(false)).toEqual([]);
        expect(onCommands).not.toHaveBeenCalled();
    });
});
