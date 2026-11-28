/**
 * What a Chat sends on its own once a used-up plan limit resets (issue #2220), instead of repeating the user's last
 * message. Providers that take a prompt to continue (Claude Code, Antigravity) send this text hidden from the timeline,
 * live and on a history replay, so the turn reads as the Agent continuing rather than the user asking.
 */
export const USAGE_LIMIT_CONTINUE_PROMPT =
    'Your usage limit has reset. Pick up where you left off and continue the work, without repeating steps that are already done.';
