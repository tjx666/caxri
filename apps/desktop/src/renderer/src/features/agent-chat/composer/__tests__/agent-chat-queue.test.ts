import { describe, expect, it } from 'vitest';

import { translate } from '../../../../i18n';
import {
    agentChatNextQueuedId,
    agentChatQueueCardLabels,
    agentChatQueueDeleteOutcome,
    agentChatQueueEntries,
    agentChatQueueHeader,
    agentChatQueueSendBlockReason,
} from '../agent-chat-queue';

describe('agentChatQueueEntries', () => {
    it('adds Edit to the shared row, including a message carrying images (edited in place)', () => {
        const [message, withImages, command] = agentChatQueueEntries(
            [
                { id: 'm1', text: 'Then run the tests' },
                { id: 'm2', text: 'Look at this', imageCount: 2 },
                {
                    id: 'c1',
                    text: '/compact keep the plan',
                    command: { name: 'compact', arguments: 'keep the plan' },
                },
            ],
            true,
            [],
            translate,
        );
        expect(message).toMatchObject({
            preview: 'Then run the tests',
            sendNowLabel: 'Steer',
            canEdit: true,
        });
        expect(withImages).toMatchObject({
            imageLabel: '2 images',
            imageCount: 2,
            text: 'Look at this',
            canEdit: true,
        });
        expect(command).toMatchObject({
            commandLabel: '/compact',
            canSendNow: false,
            canEdit: true,
        });
        expect(agentChatQueueEntries(undefined, false, [], translate)).toEqual([]);
    });

    it('lists messages still on their way after the queue, with every action held', () => {
        const entries = agentChatQueueEntries(
            [{ id: 'm1', text: 'Queued' }],
            true,
            [
                {
                    id: 'p1',
                    text: 'On its way',
                    images: [{ thumbnail: '' }],
                    placement: 'queue',
                    knownIds: new Set(),
                },
            ],
            translate,
        );
        expect(entries.map((entry) => entry.id)).toEqual(['m1', 'p1']);
        expect(entries[0]?.isPending).toBeUndefined();
        expect(entries[1]).toMatchObject({
            preview: 'On its way',
            imageLabel: '1 image',
            isPending: true,
            canEdit: false,
            canSendNow: false,
        });
    });
});

describe('agentChatNextQueuedId', () => {
    const command = {
        id: 'c1',
        text: '/compact',
        command: { name: 'compact' },
    };

    it('picks the head of the queue, unless a running turn makes that command wait', () => {
        expect(agentChatNextQueuedId(undefined, true)).toBeUndefined();
        expect(agentChatNextQueuedId([], false)).toBeUndefined();
        expect(
            agentChatNextQueuedId(
                [
                    { id: 'm1', text: 'first' },
                    { id: 'm2', text: 'second' },
                ],
                true,
            ),
        ).toBe('m1');
        expect(agentChatNextQueuedId([command, { id: 'm1', text: 'later' }], true)).toBeUndefined();
        expect(agentChatNextQueuedId([command], false)).toBe('c1');
    });
});

describe('agentChatQueueHeader', () => {
    it('tells a failed send from a Stop and offers Retry for it', () => {
        expect(
            agentChatQueueHeader({ queuePaused: true, queuePauseReason: 'sendFailed' }, translate),
        ).toEqual({
            tone: 'failed',
            text: "Couldn't send queued messages",
            resumeLabel: 'Retry',
        });
        expect(
            agentChatQueueHeader({ queuePaused: true, queuePauseReason: 'stopped' }, translate),
        ).toEqual({
            tone: 'paused',
            text: 'Queue paused · sends nothing until you resume',
            resumeLabel: 'Resume',
        });
        expect(
            agentChatQueueHeader(
                { queuePaused: true, queuePauseReason: 'deliveryUnknown' },
                translate,
            ),
        ).toMatchObject({ tone: 'paused', resumeLabel: 'Resume' });
        expect(
            agentChatQueueHeader({ queuePaused: true, queuePauseReason: 'usageGuard' }, translate),
        ).toEqual({
            tone: 'paused',
            text: 'Queue paused · weekly limit nearly reached',
        });
        expect(agentChatNextQueuedId([{ id: 'q1', text: 'hi' }], false, true)).toBeUndefined();
        expect(
            agentChatQueueHeader(
                {
                    queuePaused: true,
                    queuePauseReason: 'usageGuard',
                    usageGuard: { window: 'session' },
                },
                translate,
            )?.text,
        ).toBe('Queue paused · 5-hour limit nearly reached');
    });

    it('heads a waiting queue with nothing', () => {
        expect(agentChatQueueHeader(undefined, translate)).toBeUndefined();
        expect(agentChatQueueHeader({ queuePaused: false }, translate)).toBeUndefined();
    });
});

describe('agentChatQueueCardLabels', () => {
    const message = { sendNowLabel: 'Steer' as const };

    it('names each action, steering while a turn runs', () => {
        expect(agentChatQueueCardLabels(message, translate)).toEqual({
            deleteAriaLabel: 'Delete queued message',
            deleteTooltip: 'Delete',
            editTooltip: 'Edit',
            sendTooltip: 'Add to the running turn now',
            sendAriaLabel: 'Steer now',
        });
        expect(
            agentChatQueueCardLabels({ ...message, sendNowLabel: 'Send now' }, translate),
        ).toMatchObject({
            sendTooltip: 'Send now',
            sendAriaLabel: 'Send now',
        });
    });

    it('says every action waits while the message is still sending', () => {
        expect(
            agentChatQueueCardLabels(
                {
                    ...message,
                    isPending: true,
                },
                translate,
                'drop',
                'compacting',
            ),
        ).toEqual({
            deleteAriaLabel: 'Delete queued message',
            deleteTooltip: 'Sending…',
            editTooltip: 'Sending…',
            sendTooltip: 'Sending…',
            sendAriaLabel: 'Steer now',
        });
    });

    it('reuses the localized blocked reason tooltip when send is blocked by compaction or usage guards', () => {
        const sendNow = { sendNowLabel: 'Send now' as const };
        expect(agentChatQueueCardLabels(sendNow, translate, 'drop', 'compacting').sendTooltip).toBe(
            'Sends once the context finishes compacting',
        );
        expect(
            agentChatQueueCardLabels(sendNow, translate, 'drop', 'sessionGuard').sendTooltip,
        ).toBe('5-hour limit nearly reached. Use the usage notice to continue');
        expect(agentChatQueueCardLabels(sendNow, translate, 'drop', 'usageGuard').sendTooltip).toBe(
            'Weekly limit nearly reached. Use the usage notice to hand off',
        );
        expect(
            agentChatQueueSendBlockReason({
                isCompacting: true,
                queuePauseReason: undefined,
                usageGuardWindow: undefined,
            }),
        ).toBe('compacting');
        expect(
            agentChatQueueSendBlockReason({
                isCompacting: true,
                queuePauseReason: 'usageGuard',
                usageGuardWindow: 'session',
            }),
        ).toBe('sessionGuard');
        expect(
            agentChatQueueSendBlockReason({
                isCompacting: false,
                queuePauseReason: 'usageGuard',
                usageGuardWindow: 'weekly',
            }),
        ).toBe('usageGuard');
        expect(
            agentChatQueueSendBlockReason({
                isCompacting: false,
                queuePauseReason: 'stopped',
                usageGuardWindow: undefined,
            }),
        ).toBeUndefined();
    });
});

describe('agentChatQueueDeleteOutcome', () => {
    it('moves the text back into an empty composer so a mis-click is recoverable', () => {
        expect(agentChatQueueDeleteOutcome(true, { imageCount: 0 })).toBe('restore');
    });

    it('deletes outright when the user has a draft, so it is never clobbered', () => {
        expect(agentChatQueueDeleteOutcome(false, { imageCount: 0 })).toBe('drop');
    });

    it('deletes outright a message whose images cannot return to the composer', () => {
        expect(agentChatQueueDeleteOutcome(true, { imageCount: 2 })).toBe('drop');
    });

    it('words the delete tooltip and accessible name by the outcome', () => {
        const entry = { sendNowLabel: 'Steer' as const };
        expect(agentChatQueueCardLabels(entry, translate, 'restore')).toMatchObject({
            deleteAriaLabel: 'Move queued message back to the composer',
            deleteTooltip: 'Remove from the queue and move back to the composer',
        });
        expect(agentChatQueueCardLabels(entry, translate, 'drop')).toMatchObject({
            deleteAriaLabel: 'Delete queued message',
            deleteTooltip: 'Delete',
        });
    });
});
