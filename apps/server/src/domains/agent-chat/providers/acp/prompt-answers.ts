import type { AgentChatTurn, PromptStopReason } from '@caxri/protocol';

import { isRecord } from '../../chat-items';
import type { AgentChatSessionHost } from '../../chat-provider';
import type { JsonRpcConnection } from '../../json-rpc-connection';
import { JsonRpcRequestError } from '../../json-rpc-connection';
import type { AcpActiveTurn, AcpDialect } from './dialect';
import type { AcpRunningTools } from './running-tools';
import type { AcpPromptBlock, AcpTurnDetails } from './turn-operations';
import { stopReasonStatus } from './updates';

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

interface SentPrompt {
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
function trackPrompt(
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

/**
 * Sends one `session/prompt` request, tracks its answer, maps provider errors to turn failures, and settles the turn
 * once no held tool call keeps it open.
 */
export async function sendAcpPrompt(input: {
    connection: JsonRpcConnection;
    host: Pick<AgentChatSessionHost, 'onPromptAnswered'>;
    dialect: Pick<AcpDialect, 'usageLimitError'>;
    sessionId: string | undefined;
    turnId: string;
    prompt: number;
    blocks: AcpPromptBlock[];
    meta: Record<string, unknown> | undefined;
    activeTurn: () => AcpActiveTurn | undefined;
    runningTools: Pick<AcpRunningTools, 'endTurn'>;
    finishTurn: (turnId: string, status: AgentChatTurn['status'], details?: AcpTurnDetails) => void;
    onUsageLimit: (turnId: string) => void;
}): Promise<void> {
    let result: unknown;
    const sent = trackPrompt(input.host, input.turnId, input.prompt, input.activeTurn);
    try {
        result = await input.connection.request('session/prompt', {
            sessionId: input.sessionId,
            prompt: input.blocks,
            ...(input.meta && { _meta: input.meta }),
        });
    } catch (error) {
        sent.answered(undefined, true);
        // A stopped process already closed the turn through `onEnd`; a provider error fails it visibly.
        if (!(error instanceof JsonRpcRequestError) || !sent.isCurrent()) return;
        const usageLimit = input.dialect.usageLimitError?.(error.message);
        input.finishTurn(input.turnId, 'failed', { error: error.message, usageLimit });
        if (usageLimit) input.onUsageLimit(input.turnId);
        return;
    }
    const stopReason = isRecord(result) ? result.stopReason : undefined;
    sent.answered(stopReason, false);
    if (!sent.isCurrent()) return;
    const status = stopReasonStatus(stopReason);
    // A held end still belongs to this prompt only: a message steered in meanwhile carries the turn on.
    input.runningTools.endTurn(status, (stopped) => {
        if (sent.isCurrent()) input.finishTurn(input.turnId, stopped ?? status, { result });
    });
}
