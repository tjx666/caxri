import { z } from 'zod';

/**
 * Why a Chat cannot currently run. Closed so the Renderer maps each to actionable copy; provider text never selects UI.
 */
const agentChatFailureReasonSchema = z.enum([
    'executable_not_found',
    'spawn_failed',
    'handshake_failed',
    /**
     * The provider started and answered its handshake, but loaded no models (typically a transient network or sign-in
     * failure). Retrying once connectivity or sign-in recovers opens the Chat normally.
     */
    'models_unavailable',
    'process_exited',
    'resume_failed',
    'resume_timed_out',
    /**
     * The bound conversation is open in another client of the same provider (for example the Codex app), which holds
     * its only writer. Closing it there and retrying resumes it here.
     */
    'conversation_in_use',
    'unsupported_version',
]);

/**
 * Closed start phase attached to a failure when known, so Clients can tell mid-resume exits or timeouts from initial
 * process handshakes without parsing provider text.
 */
const agentChatFailurePhaseSchema = z.enum([
    'initialize',
    'opening',
    'session_load',
    'session_new',
    'thread_resume',
    'thread_start',
    'thread_turns_read',
]);

export const agentChatFailureSchema = z.strictObject({
    reason: agentChatFailureReasonSchema,
    detail: z.string().max(300).optional(),
    phase: agentChatFailurePhaseSchema.optional(),
});

export type AgentChatFailureReason = z.infer<typeof agentChatFailureReasonSchema>;
export type AgentChatFailurePhase = z.infer<typeof agentChatFailurePhaseSchema>;
