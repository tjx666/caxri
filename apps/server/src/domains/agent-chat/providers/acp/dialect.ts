import type {
    AgentChatCommand,
    AgentChatItem,
    AgentChatPatchOperation,
    AgentChatPlan,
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
     * Objective of a native `/goal <objective>` turn, cleared when that turn ends.
     */
    goalObjective?: string;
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
     * Whether the session's `steer` delivers a message into the running turn itself, so a strict exact-turn steer (a
     * delegating Agent's redirect) is confirmed once sent. An agent that may queue the message behind the turn, or run
     * it as the next one, leaves this off and refuses such a steer as not steerable; see `routeAcpMessage`.
     */
    exactTurnSteer?: boolean;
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
     * Whether the agent runs `/goal <objective>` natively for the lifetime of a single prompt turn without emitting
     * structured ACP goal notifications (Antigravity). Marks `goal` with `goal: true` and tracks `snapshot.goal` while
     * the turn runs.
     */
    nativeGoal?: boolean;
    /**
     * Whether `usage_update` frames emitted during a `/compact` turn carry the pre-compaction summarization total
     * rather than the compacted context size (Antigravity). Suppresses those frames and clears stale usage on finish.
     */
    compactionUsageIsStale?: boolean;
    /**
     * Whether a completed `/compact` turn was a no-op (such as Antigravity replying "Nothing to compact"), so existing
     * context usage stays intact instead of being cleared.
     */
    isNoOpCompaction?: (turnItems: readonly AgentChatItem[]) => boolean;
    /**
     * Whether a `tool_call` or `tool_call_update` id belongs to a forwarded child session and should be ignored in the
     * parent Chat timeline (Antigravity 1.5.21+ `<child-uuid>:<call-id>`).
     */
    shouldIgnoreToolCallId?: (toolCallId: string, sessionId: string | undefined) => boolean;
    /**
     * Intercepts a provider-specific checklist tool call (such as Antigravity's `update_steps`) and projects it onto
     * `snapshot.plan` instead of rendering a generic tool call row. Returns `{ handled: true, plan? }` to suppress the
     * generic row even before steps arrive.
     */
    toolCallPlan?: (
        call: AcpToolCall,
        turnId: string | undefined,
    ) => { handled: true; plan?: AgentChatPlan } | undefined;
    /**
     * Provider-specific slash command filtering and tagging over `available_commands_update`.
     */
    commands?: (available: unknown) => AgentChatCommand[];
    /**
     * Extracts an in-band fatal error from a turn's items when the agent reports a failure as a plain warning chunk and
     * still resolves `session/prompt` with `end_turn` (Antigravity `⚠ <error>`).
     */
    inBandTurnError?: (turnItems: readonly AgentChatItem[]) => string | undefined;
    /**
     * The oldest CLI version whose ACP server Chat supports. An older CLI fails the start as `unsupported_version`, so
     * the user reads "update the CLI" instead of a failed handshake; see `initializeAcpConnection`.
     */
    minimumVersion?: string;
    /**
     * Enriches the operations folded from a `session/load` replay before they replace the projection, such as attaching
     * image placeholders that the provider's replay omitted.
     */
    annotateReplay?: (
        operations: AgentChatPatchOperation[],
        sessionId: string | undefined,
    ) => AgentChatPatchOperation[] | Promise<AgentChatPatchOperation[]>;
}
