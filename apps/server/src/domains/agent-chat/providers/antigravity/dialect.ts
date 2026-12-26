import type { AgentChatSessionHost } from '../../chat-provider';
import type { AcpDialect } from '../acp/dialect';
import {
    antigravityCommands,
    antigravityConfigState,
    antigravityInBandError,
    antigravityProposedPlan,
    antigravityUsageLimitError,
    isAntigravityNoOpCompaction,
} from './items';
import { antigravityQuestions } from './questions';
import { annotateAntigravityReplayImages } from './replay-images';
import {
    antigravityToolCallPlan,
    antigravityToolPresentation,
    isAntigravityBackgroundTaskCall,
    isAntigravityChildToolCallId,
} from './tools';

/**
 * Builds the ACP dialect configuration for an Antigravity (`agy acp`) Chat session.
 */
export function createAntigravityDialect(
    agentEnvironment: AgentChatSessionHost['agentEnvironment'],
): AcpDialect {
    return {
        provider: 'antigravity',
        label: 'Antigravity',
        presentation: antigravityToolPresentation,
        questions: antigravityQuestions,
        // Without it, `agy` never sends its `ask_question` questions (agy 1.5.16), and the turn ends unanswered.
        clientCapabilities: { elicitation: { form: {} } },
        configState: antigravityConfigState,
        // `agy acp` replays no turn ends, so every replayed turn finished.
        settledReplayTurns: 'completed',
        images: true,
        // A superseding `session/prompt` is sent at once and carries on as the running turn, never queued.
        exactTurnSteer: true,
        proposedPlan: antigravityProposedPlan,
        usageLimitError: (message) => antigravityUsageLimitError(message),
        // A command `agy` started as a daemon (`IsDaemon`) or explicitly moved into its background task manager runs
        // asynchronously; a foreground one is still the turn's work.
        shouldHoldTurn: (call) =>
            call.kind === 'execute' &&
            call.rawInput.IsDaemon !== true &&
            !isAntigravityBackgroundTaskCall(call),
        // `agy acp` opened full model access to third-party ACP clients in 1.5.1 (1.5.0 allowlisted editors).
        minimumVersion: '1.5.1',
        // `agy` runs `/goal <objective>` natively for that single prompt turn without ACP goal events.
        nativeGoal: true,
        commands: antigravityCommands,
        // `agy` 1.5.21+ relays child subagent/workflow tool calls onto the root ACP stream; drop them here since
        // `AntigravityTasks` projects child work separately.
        shouldIgnoreToolCallId: isAntigravityChildToolCallId,
        // `agy acp` updates checklists via `update_steps` tool calls instead of ACP `plan` updates.
        toolCallPlan: antigravityToolCallPlan,
        // `agy` emits a pre-compaction `usage_update` during `/compact`; suppress and clear it on finish, unless `agy`
        // reported "Nothing to compact".
        compactionUsageIsStale: true,
        isNoOpCompaction: isAntigravityNoOpCompaction,
        // `agy acp` frames some fatal turn errors as `\n⚠ <error>\n` chunks with `end_turn`.
        inBandTurnError: antigravityInBandError,
        // `agy acp`'s `session/load` replays only text chunks for user messages; restore image placeholders from the
        // conversation database so `[Image #N]` pills and thumbnails resolve via `agentChat.readImage`.
        annotateReplay: (operations, sessionId) =>
            annotateAntigravityReplayImages(agentEnvironment, sessionId, operations),
    };
}
