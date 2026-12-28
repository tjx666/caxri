import type { AgentChatAutoContinue, AgentChatAutoContinueSkipReason } from '@caxri/protocol';
import {
    AGENT_CHAT_AUTO_CONTINUE_HORIZON_MS,
    AGENT_CHAT_AUTO_CONTINUE_MAX_ATTEMPTS,
} from '@caxri/protocol';

/**
 * How often waits are checked. A continuation lands at most this long after its stagger ends.
 */
export const SWEEP_INTERVAL_MS = 15_000;

/**
 * A wait that comes due this long after its time (the Mac slept through the reset, or Server Core was not running) does
 * not continue on its own: the user may have moved on, so the notice offers Continue instead. Claude Code asks the same
 * after a long sleep.
 */
export const MISSED_AFTER_MS = 30 * 60_000;

/**
 * The stagger after a reset before a Chat continues, so Chats that hit the same limit do not all start at its first
 * second, when a provider may still count the old window.
 */
const MIN_STAGGER_MS = 30_000;
const MAX_STAGGER_MS = 120_000;

/**
 * The stagger for one Chat, from a `random` value in [0, 1).
 */
function usageLimitWaitStagger(random: number): number {
    return MIN_STAGGER_MS + Math.round(random * (MAX_STAGGER_MS - MIN_STAGGER_MS));
}

/**
 * Whether a limit resetting at `resetsAt` may be waited for, or why not.
 */
export function planUsageLimitWait(input: {
    attempt: number;
    guardWindow?: 'session' | 'weekly';
    isUsageGuarded: boolean;
    now: number;
    random?: () => number;
    resetsAt: number | undefined;
    source: 'usageGuard' | 'usageLimit';
}): AgentChatAutoContinue {
    const skip = (
        reason: AgentChatAutoContinueSkipReason,
        guardWindow?: 'session' | 'weekly',
    ): AgentChatAutoContinue => ({
        status: 'skipped',
        reason,
        ...(guardWindow && { guardWindow }),
    });
    if (input.attempt > AGENT_CHAT_AUTO_CONTINUE_MAX_ATTEMPTS) return skip('attemptsUsed');
    // A reset already past, or none at all, is not a time to continue at: the provider's figure is wrong or stale.
    if (input.resetsAt === undefined || input.resetsAt <= input.now) return skip('resetUnknown');
    if (input.resetsAt - input.now > AGENT_CHAT_AUTO_CONTINUE_HORIZON_MS)
        return skip('resetTooFar');
    // A used-up 5-hour window resets without lifting the guard; a guard-stopped turn waits for the guard itself.
    if (input.source === 'usageLimit' && input.isUsageGuarded)
        return skip('usageGuard', input.guardWindow);
    return {
        status: 'waiting',
        at: input.resetsAt + usageLimitWaitStagger(input.random?.() ?? Math.random()),
    };
}
