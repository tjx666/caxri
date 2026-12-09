import { identifierSchema } from '../identifiers.js';

/**
 * The URL scheme the packaged Desktop registers with macOS (`protocols` in the root `package.json` build settings).
 */
const CAXRI_URL_SCHEME = 'caxri';

/**
 * What a `caxri://` link asks Desktop to open. `open` is the only host so later targets (`open/project/<id>`) extend
 * the same shape without colliding with Caxri's internal `caxri://session/...` editor model URIs.
 */
interface CaxriLinkTarget {
    kind: 'session';
    sessionId: string;
}

/**
 * Closed reason a `caxri://` link was rejected: `malformed` is not a parseable `caxri:` URL, `unsupported` is one whose
 * target this build does not know, `invalidId` names a target with an empty or oversized identifier.
 */
type CaxriLinkRejection = 'invalidId' | 'malformed' | 'unsupported';

export type CaxriLinkParseResult =
    { ok: true; target: CaxriLinkTarget } | { ok: false; reason: CaxriLinkRejection };

/**
 * The link that opens one Session from outside Caxri: `caxri://open/session/<session-id>`.
 */
export function sessionLink(sessionId: string): string {
    return `${CAXRI_URL_SCHEME}://open/session/${encodeURIComponent(sessionId)}`;
}

/**
 * Parses a link macOS handed to Desktop. Never throws: every failure maps to a closed {@link CaxriLinkRejection}.
 */
export function parseCaxriLink(url: string): CaxriLinkParseResult {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return { ok: false, reason: 'malformed' };
    }
    if (parsed.protocol !== `${CAXRI_URL_SCHEME}:`) return { ok: false, reason: 'malformed' };
    const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
    if (parsed.hostname !== 'open' || segments.length !== 2 || segments[0] !== 'session')
        return { ok: false, reason: 'unsupported' };
    let sessionId: string;
    try {
        sessionId = decodeURIComponent(segments[1]);
    } catch {
        return { ok: false, reason: 'invalidId' };
    }
    if (!identifierSchema.safeParse(sessionId).success) return { ok: false, reason: 'invalidId' };
    return { ok: true, target: { kind: 'session', sessionId } };
}
