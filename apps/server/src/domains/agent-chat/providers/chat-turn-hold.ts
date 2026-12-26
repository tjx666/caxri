import type {
    AgentProvider,
    ProcessRecycleReason,
    PromptAnswerOutcome,
    PromptStopReason,
    TurnHoldReleaseReason,
} from '@caxri/protocol';

/**
 * A held turn's transition, content-free: a provider holds a turn's end open while a foreground command still runs
 * (Antigravity). `AgentChatSessionHost.onTurnHold` (optional: only a provider that holds turns reports it) receives how
 * many calls hold the turn, or why and after how long it ended.
 */
export type ChatTurnHoldEvent =
    | { kind: 'held'; holdingCalls: number }
    | { kind: 'released'; reason: TurnHoldReleaseReason; holdMs: number };

/**
 * One answered prompt request of an ACP turn, content-free. A steered message is a further `session/prompt` in the same
 * turn (`prompt` counts them from 0), so a turn that never ends shows here as a prompt that was sent and never
 * answered: the evidence that the agent, not Caxri, left the turn open.
 */
interface ChatPromptAnsweredEvent {
    turnId: string;
    prompt: number;
    outcome: PromptAnswerOutcome;
    stopReason: PromptStopReason;
    durationMs: number;
}

/**
 * An idle provider child process recycle event, content-free. `commandCount` is set only when opening slash commands
 * triggered the recycle.
 */
interface ChatProcessRecycledEvent {
    provider: AgentProvider;
    reason: ProcessRecycleReason;
    commandCount?: number;
}

/**
 * The host callbacks a turn-holding or prompt-steering provider reports through; `AgentChatSessionHost` extends it.
 */
export interface ChatTurnHoldHost {
    onTurnHold?(event: ChatTurnHoldEvent): void;
    onPromptAnswered?(event: ChatPromptAnsweredEvent): void;
    onProcessRecycled?(event: ChatProcessRecycledEvent): void;
}
