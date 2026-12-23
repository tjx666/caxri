import type { AgentChatPatchOperation } from '@caxri/protocol';

import type { AgentEnvironment } from '../../../agents';
import { readAntigravityUserImageCounts } from '../../../agents';

const REPLAY_USER_ITEM_PATTERN = /^history:([1-9]\d*):user$/u;

/**
 * Restores image placeholders on replayed Antigravity user messages from the conversation database, because `agy acp`'s
 * `session/load` replays only text chunks.
 */
export function annotateAntigravityReplayImages(
    agentEnvironment: AgentEnvironment | undefined,
    sessionId: string | undefined,
    operations: AgentChatPatchOperation[],
): AgentChatPatchOperation[] {
    if (!agentEnvironment || !sessionId) return operations;
    const imageCounts = readAntigravityUserImageCounts(agentEnvironment, sessionId);
    if (!imageCounts || imageCounts.every((count) => count === 0)) return operations;
    return operations.map((operation) => {
        if (
            operation.op !== 'upsertItem' ||
            operation.item.type !== 'userMessage' ||
            operation.item.images?.length
        )
            return operation;
        const match = REPLAY_USER_ITEM_PATTERN.exec(operation.item.id);
        const count = match ? (imageCounts[Number(match[1]) - 1] ?? 0) : 0;
        if (count === 0) return operation;
        return {
            op: 'upsertItem',
            item: {
                ...operation.item,
                images: Array.from({ length: count }, () => ({})),
            },
        };
    });
}
