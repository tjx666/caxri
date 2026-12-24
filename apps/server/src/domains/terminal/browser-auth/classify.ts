import type { SessionBrowserAuthKind } from '@caxri/protocol';

const MAX_HOST_LENGTH = 255;
const MAX_COMMAND_LENGTH = 240;
const MAX_CWD_LENGTH = 240;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Auth/approval keywords that justify reporting even a loopback URL (for example a local OAuth callback test page).
 */
const LOOPBACK_AUTH_PATTERN =
    /oauth|login|signin|sign-in|sso|device|authorize|consent|approv|passkey|user_code|verify/i;

const APPROVAL_PATH_PATTERN =
    /(?:^|[/\-_?&=])(?:approv(?:e|al|ed|ing)?|passkey|consent|confirm)(?:$|[/\-_?&=])/i;

const LOGIN_URL_PATTERN =
    /oauth|login|signin|sign-in|sso|device|authorize|user_code=|verification|verify/i;

const LOGIN_HOSTS = [
    'cloudflareaccess.com',
    'auth0.com',
    'okta.com',
    'accounts.google.com',
    'login.microsoftonline.com',
] as const;

const USER_CODE_PARAM_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,14}[A-Z0-9]$/i;
/**
 * Only accept short human-entered device codes (`XXXX-XXXX`) from the generic `code` parameter so long OAuth
 * authorization codes or tokens are never captured or displayed.
 */
const SHORT_DEVICE_CODE_PATTERN = /^[A-Z0-9]{3,5}-[A-Z0-9]{3,5}$/;

const SECRET_FLAG_PATTERNS = [
    /(--(?:token|password|passwd|secret|api[-_]?key|client[-_]?secret))([= ])([^\s"']+)/gi,
    /\b(bearer)\s+([^\s"']+)/gi,
    /\b(authorization:\s*)(?!bearer\b)([^\s"']+)/gi,
] as const;

export interface ClassifiedBrowserOpen {
    kind: SessionBrowserAuthKind;
    host: string;
    userCode?: string;
}

function isLoopbackHost(hostname: string): boolean {
    const normalized = hostname.toLowerCase();
    return LOOPBACK_HOSTS.has(normalized) || normalized.endsWith('.localhost');
}

function isKnownLoginHost(hostname: string, pathname: string): boolean {
    const normalized = hostname.toLowerCase();
    if (LOGIN_HOSTS.some((suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`)))
        return true;
    return normalized === 'github.com' && /^\/login(?:\/|$)/i.test(pathname);
}

function extractUserCode(searchParameters: URLSearchParams): string | undefined {
    const userCode = searchParameters.get('user_code')?.trim();
    if (
        userCode &&
        userCode.length >= 4 &&
        userCode.length <= 16 &&
        USER_CODE_PARAM_PATTERN.test(userCode)
    )
        return userCode;
    const code = searchParameters.get('code')?.trim();
    if (code && SHORT_DEVICE_CODE_PATTERN.test(code)) return code;
    return undefined;
}

/**
 * Parses and classifies an external browser URL opened by an Agent or Session shell. Returns `undefined` for
 * non-HTTP(S) schemes, malformed URLs, and plain loopback preview pages with no authentication or approval semantics.
 */
export function classifyBrowserOpenUrl(rawUrl: string): ClassifiedBrowserOpen | undefined {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        return undefined;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    const pathAndSearch = `${parsed.pathname}${parsed.search}`;
    if (isLoopbackHost(parsed.hostname) && !LOOPBACK_AUTH_PATTERN.test(pathAndSearch))
        return undefined;
    const host = (parsed.host || parsed.hostname).toLowerCase().slice(0, MAX_HOST_LENGTH);
    if (!host) return undefined;
    const userCode = extractUserCode(parsed.searchParams);
    let kind: SessionBrowserAuthKind = 'open';
    if (APPROVAL_PATH_PATTERN.test(pathAndSearch)) kind = 'approval';
    else if (
        isKnownLoginHost(parsed.hostname, parsed.pathname) ||
        LOGIN_URL_PATTERN.test(`${parsed.hostname}${pathAndSearch}`)
    )
        kind = 'login';
    return {
        kind,
        host,
        ...(userCode && { userCode }),
    };
}

function foldHomeDirectory(text: string, homeDirectory: string): string {
    return homeDirectory.length > 1 ? text.replaceAll(homeDirectory, '~') : text;
}

/**
 * Shortens and redacts the requester's command line for display in the HUD and sidebar tooltip. Never logged.
 */
export function redactDisplayCommand(rawCommand: string, homeDirectory: string): string {
    let text = rawCommand.replaceAll(/\s+/g, ' ').trim();
    text = foldHomeDirectory(text, homeDirectory);
    text = text.replaceAll(SECRET_FLAG_PATTERNS[0], '$1$2[redacted]');
    text = text.replaceAll(SECRET_FLAG_PATTERNS[1], '$1 [redacted]');
    text = text.replaceAll(SECRET_FLAG_PATTERNS[2], '$1[redacted]');
    return text.length > MAX_COMMAND_LENGTH ? `${text.slice(0, MAX_COMMAND_LENGTH - 1)}…` : text;
}

/**
 * Folds the home directory prefix in a working directory for compact HUD display. Never logged.
 */
export function shortenCwd(rawCwd: string, homeDirectory: string): string {
    const trimmed = rawCwd.trim();
    if (!trimmed) return '';
    const folded =
        homeDirectory.length > 1 &&
        (trimmed === homeDirectory || trimmed.startsWith(`${homeDirectory}/`))
            ? `~${trimmed.slice(homeDirectory.length)}`
            : trimmed;
    return folded.length > MAX_CWD_LENGTH ? `${folded.slice(0, MAX_CWD_LENGTH - 1)}…` : folded;
}
