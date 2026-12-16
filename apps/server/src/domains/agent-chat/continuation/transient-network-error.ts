import { USAGE_LIMIT_CONTINUE_PROMPT } from './usage-limit-continue-prompt';

/**
 * What a Chat sends on its own after a transient network error interrupts a turn, instead of repeating the user's last
 * message. Providers that take a prompt to continue (Claude Code, Antigravity, Grok Build) send this text hidden from
 * the timeline, live and on a history replay, so the turn reads as the Agent continuing rather than the user asking.
 */
export const NETWORK_ERROR_CONTINUE_PROMPT =
    'The previous turn was interrupted by a temporary network error. Pick up where you left off and continue the work, without repeating steps that are already done.';

export type AutoContinueReason = 'modelSwitch' | 'networkError' | 'usageLimit';

/**
 * What a Chat sends on its own after switching to another model because the previous model's quota ran out or reached
 * its 5-hour guard (issue #4339), hidden from the timeline like the other continuation prompts.
 */
const MODEL_SWITCH_CONTINUE_PROMPT =
    "The previous model's usage limit ran out, so this conversation now continues on another model. Pick up where you left off and continue the work, without repeating steps that are already done.";

/**
 * The hidden prompt a Chat sends on its own when continuing after a usage-limit reset, a transient network error, or a
 * switch to another model.
 */
export function autoContinuePrompt(reason: AutoContinueReason = 'usageLimit'): string {
    if (reason === 'modelSwitch') return MODEL_SWITCH_CONTINUE_PROMPT;
    return reason === 'networkError' ? NETWORK_ERROR_CONTINUE_PROMPT : USAGE_LIMIT_CONTINUE_PROMPT;
}

/**
 * Whether `text` is one of Caxri's own hidden automatic-continuation prompts, so a history replay keeps it out of the
 * timeline as the live Chat did.
 */
export function isHiddenContinuePrompt(text: string): boolean {
    const trimmed = text.trim();
    return [
        USAGE_LIMIT_CONTINUE_PROMPT,
        NETWORK_ERROR_CONTINUE_PROMPT,
        MODEL_SWITCH_CONTINUE_PROMPT,
    ].includes(trimmed);
}

/**
 * Failures that must never trigger an automatic network retry: client/validation errors, authentication/authorization
 * failures, quota/billing errors (owned by `ChatUsageLimitWaits`), and model configuration errors.
 */
const NON_RETRYABLE_ERROR =
    /\b(?:400|401|403|404|422)\b|unauthorized|invalid api key|authentication|not authenticated|sign in|please log in|forbidden|exhausted your quota|quota exhausted|quota reached|resource_exhausted|usage limit|billing|credit|unknown model|model not found|plan model not specified|context length|prompt is too long|invalid_request_error/iu;

/**
 * Provider error messages that indicate a transient network drop, proxy reset, timeout, or upstream 502/503/504/529
 * outage where continuing after a short backoff is safe and useful.
 */
const TRANSIENT_NETWORK_ERROR =
    /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ENETDOWN|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)\b|connection dropped|connection reset|connection closed|connection error|connection timed out|socket hang up|stream disconnected|network issue connecting to the server|network error|fetch failed|request timed out|timed out|unavailable \(code 503\)|\bAPI Error:\s*(?:502|503|504|529)\b|\b(?:502|503|504)\s+(?:bad gateway|service unavailable|gateway timeout)\b|overloaded_error/iu;

/**
 * Whether a failed turn's error text describes a transient network or upstream connectivity failure that Caxri may
 * automatically continue after a short backoff.
 */
export function isTransientNetworkError(message: string | undefined): boolean {
    if (!message) return false;
    const trimmed = message.trim();
    if (!trimmed || NON_RETRYABLE_ERROR.test(trimmed)) return false;
    return TRANSIENT_NETWORK_ERROR.test(trimmed);
}
