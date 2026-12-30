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

    it('hides replayed /compact commands and emits compacted notices in timeline position', () => {
        const updates = grokUpdates();
        updates.beginReplay();
        updates.setEventTime(1_000);
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('hello') });
        updates.setEventTime(2_000);
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('Hi.') });
        updates.setEventTime(3_000);
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('/compact') });
        updates.setEventTime(3_500);
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('Compacted.') });
        updates.setEventTime(4_000);
        updates.onSessionUpdate({
            sessionUpdate: 'user_message_chunk',
            ...text('/compact focus on tests'),
        });
        updates.setEventTime(5_000);
        updates.onSessionUpdate({
            sessionUpdate: 'user_message_chunk',
            content: { type: 'image', mimeType: 'image/png', data: 'AA==' },
        });
        const operations = updates.endReplay(true, 'completed');
        const items = operations.flatMap((operation) =>
            operation.op === 'upsertItem' ? [operation.item] : [],
        );
        expect(
            items
                .filter((item) => item.type === 'userMessage')
                .map((item) => (item.images?.length ? '[image]' : item.text)),
        ).toEqual(['hello', '[image]']);
        expect(
            items.map((item) =>
                item.type === 'notice'
                    ? [item.id, item.turnId, item.kind, item.createdAt]
                    : [item.id, item.turnId, item.type, item.createdAt],
            ),
        ).toEqual([
            ['history:1:user', 'history:1', 'userMessage', 1_000],
            [expect.stringContaining('history:1:message'), 'history:1', 'agentMessage', 2_000],
            [expect.stringContaining('history:2:message'), 'history:2', 'agentMessage', 3_500],
            ['history:2:compacted', 'history:2', 'compacted', 3_500],
            ['history:3:compacted', 'history:3', 'compacted', 4_000],
            ['history:4:user', 'history:4', 'userMessage', 5_000],
        ]);
        expect(updates.endedWithCompaction).toBe(false);
    });

    it('sets endedWithCompaction only when the final replayed turn is a completed compaction', () => {
        const updates = grokUpdates();
        updates.beginReplay();
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('hello') });
        updates.onSessionUpdate({ sessionUpdate: 'agent_message_chunk', ...text('Hi.') });
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('/compact') });
        const completedOps = updates.endReplay(true, 'completed');
        expect(updates.endedWithCompaction).toBe(true);
        const completedItems = completedOps.flatMap((operation) =>
            operation.op === 'upsertItem' ? [operation.item] : [],
        );
        expect(completedItems.at(-1)).toEqual({
            id: 'history:2:compacted',
            turnId: 'history:2',
            type: 'notice',
            kind: 'compacted',
        });

        updates.beginReplay();
        updates.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('/compact') });
        expect(updates.endReplay(false, 'completed')).toEqual([]);
        expect(updates.endedWithCompaction).toBe(false);
    });

    it('omits compacted notice for interrupted, no-op, or in-band error replayed /compact turns', () => {
        const interrupted = grokUpdates();
        interrupted.beginReplay();
        interrupted.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('/compact') });
        applyGrokExtensionUpdate(
            interrupted,
            {
                sessionUpdate: 'turn_completed',
                prompt_id: '6b1d3a52-1c5e-4f7e-9d0a-2f6c0a1b2c3e',
                stop_reason: 'cancelled',
            },
            () => {},
        );
        const interruptedOps = interrupted.endReplay(true, 'interrupted');
        expect(
            interruptedOps.some(
                (operation) =>
                    operation.op === 'upsertItem' &&
                    operation.item.type === 'notice' &&
                    operation.item.kind === 'compacted',
            ),
        ).toBe(false);
        expect(interrupted.endedWithCompaction).toBe(false);

        const unsettled = grokUpdates();
        unsettled.beginReplay();
        unsettled.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('/compact') });
        const unsettledOps = unsettled.endReplay(true, 'interrupted');
        expect(
            unsettledOps.some(
                (operation) =>
                    operation.op === 'upsertItem' &&
                    operation.item.type === 'notice' &&
                    operation.item.kind === 'compacted',
            ),
        ).toBe(false);
        expect(unsettled.endedWithCompaction).toBe(false);

        const dialectAware = new AcpUpdates({
            apply: () => {},
            activeTurnId: () => {},
            presentation: grokToolPresentation,
            isNoOpCompaction: (items) =>
                items.some((item) => item.type === 'agentMessage' && item.text.includes('Nothing')),
            inBandTurnError: (items) => {
                const last = items.findLast((item) => item.type !== 'reasoning');
                return last?.type === 'agentMessage' && last.text.startsWith('⚠')
                    ? last.text
                    : undefined;
            },
        });
        dialectAware.beginReplay();
        dialectAware.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('/compact') });
        dialectAware.onSessionUpdate({
            sessionUpdate: 'agent_message_chunk',
            ...text('Nothing to compact.'),
        });
        const noOpOps = dialectAware.endReplay(true, 'completed');
        expect(
            noOpOps.some(
                (operation) =>
                    operation.op === 'upsertItem' &&
                    operation.item.type === 'notice' &&
                    operation.item.kind === 'compacted',
            ),
        ).toBe(false);
        expect(dialectAware.endedWithCompaction).toBe(false);

        dialectAware.beginReplay();
        dialectAware.onSessionUpdate({ sessionUpdate: 'user_message_chunk', ...text('/compact') });
        dialectAware.onSessionUpdate({
            sessionUpdate: 'agent_message_chunk',
            ...text('⚠ You have exhausted your quota on this model.'),
        });
        const errorOps = dialectAware.endReplay(true, 'completed');
        expect(
            errorOps.some(
                (operation) =>
                    operation.op === 'upsertItem' &&
                    operation.item.type === 'notice' &&
                    operation.item.kind === 'compacted',
            ),
        ).toBe(false);
        expect(dialectAware.endedWithCompaction).toBe(false);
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

    it('reports live non-empty session_info_update titles and ignores blank or replayed ones', () => {
        const onSessionInfoTitle = vi.fn();
        const updates = new AcpUpdates({
            apply: () => {},
            activeTurnId: () => {},
            presentation: grokToolPresentation,
            displayText: grokDisplayText,
            onSessionInfoTitle,
        });

        updates.beginReplay();
        updates.onSessionUpdate({
            sessionUpdate: 'session_info_update',
            title: 'Replayed Title',
        });
        updates.endReplay(true, 'completed');
        expect(onSessionInfoTitle).not.toHaveBeenCalled();

        updates.onSessionUpdate({
            sessionUpdate: 'session_info_update',
            title: ' '.repeat(3),
        });
        updates.onSessionUpdate({
            sessionUpdate: 'session_info_update',
        });
        expect(onSessionInfoTitle).not.toHaveBeenCalled();

        updates.onSessionUpdate({
            sessionUpdate: 'session_info_update',
            title: 'Live Generated Title',
        });
        updates.onSessionUpdate({
            sessionUpdate: 'session_info_update',
            title: '  Live Generated Title  ',
        });
        expect(onSessionInfoTitle).toHaveBeenCalledOnce();

        updates.onSessionUpdate({
            sessionUpdate: 'session_info_update',
            title: 'Updated Title',
        });
        expect(onSessionInfoTitle).toHaveBeenCalledTimes(2);
    });
});
