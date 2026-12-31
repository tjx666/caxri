import {
    isHiddenContinuePrompt,
    MODEL_SWITCH_CONTINUE_PROMPT,
    NETWORK_ERROR_CONTINUE_PROMPT,
    USAGE_LIMIT_CONTINUE_PROMPT,
} from '../../agents';

export { isHiddenContinuePrompt, NETWORK_ERROR_CONTINUE_PROMPT };

export type AutoContinueReason = 'modelSwitch' | 'networkError' | 'usageLimit';

/**
 * The hidden prompt a Chat sends on its own when continuing after a usage-limit reset, a transient network error, or a
 * switch to another model.
 */
export function autoContinuePrompt(reason: AutoContinueReason = 'usageLimit'): string {
    if (reason === 'modelSwitch') return MODEL_SWITCH_CONTINUE_PROMPT;
    return reason === 'networkError' ? NETWORK_ERROR_CONTINUE_PROMPT : USAGE_LIMIT_CONTINUE_PROMPT;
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
