/**
 * Virtual editor tab for one Session's dedicated usage analysis page: `caxri-session-usage://<encodedSessionId>`. The
 * Session id is percent-encoded so a separator inside it can never be read as a second path segment.
 */
const SESSION_USAGE_TAB_PREFIX = 'caxri-session-usage://';

export function sessionUsageTabPath(sessionId: string): string {
    return `${SESSION_USAGE_TAB_PREFIX}${encodeURIComponent(sessionId)}`;
}

export function parseSessionUsageTab(tabPath: string): { sessionId: string } | undefined {
    if (!tabPath.startsWith(SESSION_USAGE_TAB_PREFIX)) return undefined;
    const encoded = tabPath.slice(SESSION_USAGE_TAB_PREFIX.length);
    if (!encoded || encoded.includes('/')) return undefined;
    try {
        const sessionId = decodeURIComponent(encoded);
        return sessionId ? { sessionId } : undefined;
    } catch {
        return undefined;
    }
}

export function isSessionUsageTabPath(tabPath: string): boolean {
    return parseSessionUsageTab(tabPath) !== undefined;
}
