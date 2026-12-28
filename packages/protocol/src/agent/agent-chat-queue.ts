import { z } from 'zod';

import { agentChatCommandSchema } from './agent-chat-commands.js';
import { MAX_AGENT_CHAT_IMAGES, MAX_AGENT_CHAT_MESSAGE_LENGTH } from './agent-chat-limits.js';
import { agentChatPathReferencePreview } from './agent-chat-path-references.js';

/**
 * A follow-up message held by Server Core until the running turn ends. Image data stays on Server Core; the Client sees
 * the count.
 */
export const agentChatQueuedMessageSchema = z.strictObject({
    id: z.string().min(1).max(200),
    text: z.string().max(MAX_AGENT_CHAT_MESSAGE_LENGTH),
    imageCount: z.number().int().min(1).max(MAX_AGENT_CHAT_IMAGES).optional(),
    /**
     * Set when the queued input runs a slash command rather than sending a message.
     */
    command: z
        .strictObject({
            name: agentChatCommandSchema.shape.name,
            arguments: z.string().max(MAX_AGENT_CHAT_MESSAGE_LENGTH).optional(),
        })
        .optional(),
});
export type AgentChatQueuedMessage = z.infer<typeof agentChatQueuedMessageSchema>;

/**
 * One queued follow-up as the queue card's row names it, on Desktop and on the phone.
 */
export interface AgentChatQueueEntry {
    id: string;
    /**
     * The message text, or a command's arguments; the command itself is `commandLabel`. Whitespace is collapsed so a
     * one- or two-line row shows words, not blank lines.
     */
    preview: string;
    commandLabel: string | undefined;
    /**
     * `1 image` or `3 images` when the message carries images.
     */
    imageLabel: string | undefined;
    /**
     * `Steer` while a turn runs, because sending now joins that turn; `Send now` when the Chat is idle (a paused
     * queue).
     */
    sendNowLabel: 'Send now' | 'Steer';
    /**
     * A command cannot join a running turn, so it waits for its own. The row then says so in place of its Steer action,
     * instead of showing a disabled Steer whose reason only a tooltip explains.
     */
    waitsForTurn: boolean;
    /**
     * False while the entry waits for the turn (`waitsForTurn`); a Client may clear it further, for a message still on
     * its way to Server Core.
     */
    canSendNow: boolean;
    /**
     * Every queued entry can be edited. Images stay on Server Core and never come back to a composer, so a message
     * carrying them is edited in place (`agentChat.editQueued`) instead, keeping its images; any other is taken back
     * into the composer by `agentChat.takeQueued`, which also gives the phone, whose queue holds only a preview, the
     * full text.
     */
    canEdit: boolean;
}

export function agentChatQueueEntry(
    message: AgentChatQueuedMessage,
    isTurnRunning: boolean,
): AgentChatQueueEntry {
    const imageCount = message.imageCount ?? 0;
    const isWaitsForTurn = isTurnRunning && message.command !== undefined;
    return {
        id: message.id,
        preview: (message.command
            ? (message.command.arguments ?? '')
            : agentChatPathReferencePreview(message.text)
        )
            .replaceAll(/\s+/gu, ' ')
            .trim(),
        commandLabel: message.command && `/${message.command.name}`,
        imageLabel:
            imageCount === 0 ? undefined : imageCount === 1 ? '1 image' : `${imageCount} images`,
        sendNowLabel: isTurnRunning ? 'Steer' : 'Send now',
        waitsForTurn: isWaitsForTurn,
        canSendNow: !isWaitsForTurn,
        canEdit: true,
    };
}
