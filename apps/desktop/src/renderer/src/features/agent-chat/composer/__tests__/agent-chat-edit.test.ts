import type { AgentChatImageInput, AgentChatItem, AgentChatSnapshot } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { translate } from '../../../../i18n';
import {
    agentChatEditAvailability,
    agentChatEditCaption,
    agentChatEditRemovedTurns,
    agentChatForkAvailability,
    agentChatRestoreAvailability,
    agentChatRestoredImageAttachments,
    agentChatStoppedTurnEditTarget,
} from '../agent-chat-edit';

type EditSnapshot = Pick<AgentChatSnapshot, 'activeTurnId' | 'items' | 'turns'> &
    Partial<Pick<AgentChatSnapshot, 'operation' | 'queue' | 'queueLength'>>;

function user(
    id: string,
    turnId: string,
    images?: Array<{ thumbnail?: string }>,
    extra?: Partial<Extract<AgentChatItem, { type: 'userMessage' }>>,
): AgentChatItem {
    return { id, type: 'userMessage', text: id, turnId, ...(images && { images }), ...extra };
}

const settled: EditSnapshot = {
    items: [user('u1', 't1'), user('u2', 't2', [{}]), user('u3', 't3')],
    turns: [
        { id: 't1', status: 'completed' },
        { id: 't2', status: 'completed' },
        { id: 't3', status: 'completed' },
    ],
};

describe('Agent Chat edit from here', () => {
    it('enables the action for a settled message (including images when supported) and explains every refusal', () => {
        expect(agentChatEditAvailability(settled, 'u1')).toEqual({ canEdit: true });
        expect(agentChatEditAvailability(settled, 'u2')).toEqual({ canEdit: true });
        expect(agentChatEditAvailability(settled, 'u2', { supportsImages: false })).toEqual({
            canEdit: false,
            reason: 'agentChat.edit.imagesUnsupported',
        });
        expect(agentChatEditAvailability({ ...settled, activeTurnId: 't3' }, 'u1')).toEqual({
            canEdit: false,
            reason: 'agentChat.edit.stopToEdit',
        });
    });

    it('forks a message with images too, but not while a turn runs', () => {
        expect(agentChatForkAvailability(settled, 'u2')).toEqual({ canFork: true });
        expect(agentChatForkAvailability({ ...settled, activeTurnId: 't3' }, 'u1')).toEqual({
            canFork: false,
            reason: 'agentChat.edit.stopToFork',
        });
        expect(agentChatForkAvailability(settled, 'missing')).toEqual({
            canFork: false,
            reason: 'agentChat.edit.cannotFork',
        });
    });

    it('restores code to any settled message, images included, and explains a running turn', () => {
        expect(agentChatRestoreAvailability(settled, 'u1')).toEqual({ restoredTurns: 3 });
        expect(agentChatRestoreAvailability(settled, 'u2')).toEqual({ restoredTurns: 2 });
        expect(agentChatRestoreAvailability({ ...settled, activeTurnId: 't3' }, 'u3')).toEqual({
            reason: 'agentChat.edit.stopToRestore',
        });
        expect(agentChatRestoreAvailability(settled, 'gone')).toEqual({
            reason: 'agentChat.edit.cannotRestore',
        });
    });

    it('counts the turns an edit replaces, and ends an edit whose message is gone', () => {
        const edit = { itemId: 'u1', restoreFiles: false, previousDraft: '', appendedDraft: '' };
        expect(agentChatEditRemovedTurns(settled, edit)).toBe(3);
        expect(agentChatEditRemovedTurns({ ...settled, activeTurnId: 't3' }, edit)).toBe(3);
        expect(agentChatEditRemovedTurns({ items: [], turns: [] }, edit)).toBeUndefined();
        expect(agentChatEditCaption(1, translate)).toBe(
            'Editing an earlier message · its turn will be replaced and kept as an earlier version',
        );
        expect(agentChatEditCaption(3, translate)).toBe(
            'Editing an earlier message · 3 turns will be replaced and kept as an earlier version',
        );
    });
});

describe('agentChatRestoredImageAttachments', () => {
    const img1: AgentChatImageInput = {
        mediaType: 'image/png',
        data: 'AAAA',
        thumbnail: 'data:image/jpeg;base64,t1',
    };
    const img2: AgentChatImageInput = {
        mediaType: 'image/jpeg',
        data: 'BBBB',
        thumbnail: 'data:image/jpeg;base64,t2',
    };

    it('binds tokens only when the corresponding [Image #N] placeholder appears in the text', () => {
        const withPlaceholders = agentChatRestoredImageAttachments(
            [img1, img2],
            'Compare [Image #1] and [Image #2]',
        );
        expect(withPlaceholders.map(({ image, token }) => ({ image, token }))).toEqual([
            { image: img1, token: 1 },
            { image: img2, token: 2 },
        ]);

        const partial = agentChatRestoredImageAttachments([img1, img2], 'See [Image #2] only');
        expect(partial.map(({ image, token }) => ({ image, token }))).toEqual([
            { image: img1, token: undefined },
            { image: img2, token: 2 },
        ]);

        const none = agentChatRestoredImageAttachments([img1], 'no placeholder');
        expect(none.map(({ image, token }) => ({ image, token }))).toEqual([
            { image: img1, token: undefined },
        ]);
    });
});

describe('agentChatStoppedTurnEditTarget', () => {
    const stoppedByUser: EditSnapshot = {
        items: [
            user('u1', 't1'),
            { id: 'a1', type: 'agentMessage', text: 'done', streaming: false, turnId: 't1' },
            user('u2', 't2', undefined, { text: 'fix the build' }),
            { id: 'a2', type: 'agentMessage', text: 'partial', streaming: false, turnId: 't2' },
        ],
        turns: [
            { id: 't1', status: 'completed' },
            { id: 't2', status: 'interrupted', stoppedBy: 'user' },
        ],
    };

    it('targets the latest user-stopped turn message when idle with an empty queue', () => {
        expect(agentChatStoppedTurnEditTarget(stoppedByUser, { canRewind: true })).toEqual({
            itemId: 'u2',
            text: 'fix the build',
            turnId: 't2',
        });
    });

    it('allows editing a stopped turn message with images only when the provider supports images', () => {
        const withImage: EditSnapshot = {
            items: [user('u2', 't2', [{ thumbnail: 'data:image/jpeg;base64,t1' }])],
            turns: [{ id: 't2', status: 'interrupted', stoppedBy: 'user' }],
        };
        expect(
            agentChatStoppedTurnEditTarget(withImage, { canRewind: true, supportsImages: true }),
        ).toEqual({
            itemId: 'u2',
            text: 'u2',
            turnId: 't2',
        });
        expect(
            agentChatStoppedTurnEditTarget(withImage, { canRewind: true, supportsImages: false }),
        ).toBeUndefined();
    });

    it('falls back to prompt history once the stopped turn was cancelled with Escape, until a newer turn stops', () => {
        expect(
            agentChatStoppedTurnEditTarget(stoppedByUser, {
                canRewind: true,
                dismissedTurnId: 't2',
            }),
        ).toBeUndefined();
        expect(
            agentChatStoppedTurnEditTarget(stoppedByUser, {
                canRewind: true,
                dismissedTurnId: 't1',
            }),
        ).toEqual({ itemId: 'u2', text: 'fix the build', turnId: 't2' });
    });

    it('returns undefined when the provider cannot rewind or the latest turn was not manually stopped by the user', () => {
        expect(agentChatStoppedTurnEditTarget(stoppedByUser, { canRewind: false })).toBeUndefined();
        expect(agentChatStoppedTurnEditTarget(settled, { canRewind: true })).toBeUndefined();
        expect(
            agentChatStoppedTurnEditTarget(
                {
                    ...stoppedByUser,
                    turns: [
                        { id: 't1', status: 'completed' },
                        { id: 't2', status: 'interrupted', stoppedBy: 'agent' },
                    ],
                },
                { canRewind: true },
            ),
        ).toBeUndefined();
        expect(
            agentChatStoppedTurnEditTarget(
                {
                    ...stoppedByUser,
                    turns: [
                        { id: 't1', status: 'completed' },
                        { id: 't2', status: 'interrupted', stoppedBy: 'usageGuard' },
                    ],
                },
                { canRewind: true },
            ),
        ).toBeUndefined();
        expect(
            agentChatStoppedTurnEditTarget(
                {
                    ...stoppedByUser,
                    turns: [
                        { id: 't1', status: 'completed' },
                        { id: 't2', status: 'failed' },
                    ],
                },
                { canRewind: true },
            ),
        ).toBeUndefined();
    });

    it('returns undefined while a turn or compaction runs, or when messages wait in the queue', () => {
        expect(
            agentChatStoppedTurnEditTarget(
                { ...stoppedByUser, activeTurnId: 't3' },
                { canRewind: true },
            ),
        ).toBeUndefined();
        expect(
            agentChatStoppedTurnEditTarget(
                { ...stoppedByUser, operation: 'compacting' },
                { canRewind: true },
            ),
        ).toBeUndefined();
        expect(
            agentChatStoppedTurnEditTarget(
                { ...stoppedByUser, queue: [{ id: 'q1', text: 'next' }] },
                { canRewind: true },
            ),
        ).toBeUndefined();
        expect(
            agentChatStoppedTurnEditTarget(
                { ...stoppedByUser, queueLength: 1 },
                { canRewind: true },
            ),
        ).toBeUndefined();
        expect(
            agentChatStoppedTurnEditTarget(stoppedByUser, {
                canRewind: true,
                hasPendingQueue: true,
            }),
        ).toBeUndefined();
    });

    it('returns undefined when a newer user message or steered follow-up appeared after the turn started', () => {
        expect(
            agentChatStoppedTurnEditTarget(
                {
                    ...stoppedByUser,
                    items: [...stoppedByUser.items, user('u3', 't3')],
                },
                { canRewind: true },
            ),
        ).toBeUndefined();
        expect(
            agentChatStoppedTurnEditTarget(
                {
                    ...stoppedByUser,
                    items: [
                        ...stoppedByUser.items,
                        user('u2b', 't2', undefined, { delivery: 'steered' }),
                    ],
                },
                { canRewind: true },
            ),
        ).toBeUndefined();
    });
});
