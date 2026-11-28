import type {
    AgentChatSnapshot,
    AgentChatTurn,
    AgentChatUsageLimit,
    AgentProvider,
} from '@caxri/protocol';

import type { AcpToolCall, AcpToolPresentation } from './items';
import type { AcpQuestionDialect } from './requests';

type Json = Record<string, unknown>;

export interface AcpActiveTurn {
    id: string;
    startedAt: number;
    isCompaction: boolean;
    /**
     * Which `session/prompt` request carries the turn now. An agent that takes a mid-turn message as a new prompt ends
     * the earlier request on its own, and that request's answer no longer ends the turn (see
     * `AcpChatSession.supersedePrompt`).
     */
    prompt: number;
    /**
     * Settle every `interrupt()` waiting for the cancelled prompt to answer; a repeated Stop adds another.
     */
    onFinished: Array<() => void>;
}

/**
 * What differs between ACP agents at the level a session needs before it opens: its name in errors, its tool titles,
 * and its extensions to the update and request streams.
 */
export interface AcpDialect {
    provider: AgentProvider;
    /**
     * The agent's name in errors, e.g. `Grok Build`.
     */
    label: string;
    presentation: AcpToolPresentation;
    questions?: AcpQuestionDialect;
    /**
     * Client capabilities `initialize` adds for this agent only, such as Antigravity's `elicitation.form`, which `agy`
     * needs before it sends its questions to the client at all.
     */
    clientCapabilities?: Json;
    displayText?: (content: Json | undefined) => string | undefined;
    configState?: (configOptions: unknown) => Partial<AgentChatSnapshot> | undefined;
    /**
     * The status a replayed turn the agent did not mark finished gets; see `AcpUpdates.endReplay`.
     */
    settledReplayTurns: AgentChatTurn['status'];
    /**
     * Whether `session/prompt` takes image content blocks (the agent's `promptCapabilities.image`).
     */
    images?: boolean;
    /**
     * The plan a finished tool call proposes for approval in plan mode, if it is one, such as Antigravity writing its
     * plan artifact with a feedback request. The Chat shows it as a proposed plan, which offers Start Building.
     */
    proposedPlan?: (call: AcpToolCall) => string | undefined;
    /**
     * The used-up limit a failed prompt's error message reports when the agent refused the turn because the plan's
     * quota is used up, with the reset time when the message names one; undefined for any other failure.
     */
    usageLimitError?: (message: string) => AgentChatUsageLimit | undefined;
    /**
     * Whether a still-running tool call keeps the turn open after its prompt answered, for an agent that ends a prompt
     * while a foreground command it moved to the background still runs; see `AcpRunningTools`.
     */
    shouldHoldTurn?: (call: AcpToolCall) => boolean;
    /**
     * The oldest CLI version whose ACP server Chat supports. An older CLI fails the start as `unsupported_version`, so
     * the user reads "update the CLI" instead of a failed handshake; see `initializeAcpConnection`.
     */
    minimumVersion?: string;
}
