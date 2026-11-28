import type { PromptStopReason } from '@caxri/protocol';

import type { AgentChatSessionHost } from '../../chat-provider';

const PROMPT_STOP_REASONS: ReadonlySet<PromptStopReason> = new Set([
    'cancelled',
    'end_turn',
    'max_tokens',
    'max_turn_requests',
    'refusal',
]);

/**
 * A prompt answer's `stopReason` as the closed log value: an ACP stop reason, `none` when absent, `other` otherwise.
 */
function promptStopReason(stopReason: unknown): PromptStopReason {
    if (stopReason === undefined || stopReason === null) return 'none';
    return PROMPT_STOP_REASONS.has(stopReason as PromptStopReason)
        ? (stopReason as PromptStopReason)
        : 'other';
}

export interface SentPrompt {
    /**
     * Whether the turn is still running on this prompt, rather than having ended or moved to a later steered one.
     */
    isCurrent(): boolean;
    /**
     * Reports the answer (`agent_chat.prompt_answered`). Call it before the answer is applied, so the outcome says
     * whether the prompt was still current: the earlier prompt of a steered turn reads `superseded`, and one answering
     * after its turn ended reads `stale`.
     */
    answered(stopReason: unknown, isFailure: boolean): void;
}

/**
 * Starts tracking prompt request `prompt` of turn `turnId` against the session's running turn.
 */
export function trackPrompt(
    host: Pick<AgentChatSessionHost, 'onPromptAnswered'>,
    turnId: string,
    prompt: number,
    activeTurn: () => { id: string; prompt: number } | undefined,
): SentPrompt {
    const sentAt = Date.now();
    const isCurrent = () => {
        const turn = activeTurn();
        return turn?.id === turnId && turn.prompt === prompt;
    };
    return {
        isCurrent,
        answered: (stopReason, isFailure) => {
            const laterOutcome = activeTurn()?.id === turnId ? 'superseded' : 'stale';
            host.onPromptAnswered?.({
                turnId,
                prompt,
                outcome: isCurrent() ? (isFailure ? 'failed' : 'current') : laterOutcome,
                stopReason: promptStopReason(stopReason),
                durationMs: Date.now() - sentAt,
            });
        },
    };
}
