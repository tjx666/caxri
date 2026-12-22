import { CaxriError, MAX_AGENT_SESSION_SEND_TEXT_LENGTH } from '@caxri/protocol';

import { readBoundedTextFile } from './text-file';
import type { RemoteCommandDefinition } from './types';

/**
 * A character is at most four UTF-8 bytes, so the file read is bounded by bytes and the schema then bounds characters.
 */
const MAX_UTF8_BYTES_PER_CHAR = 4;

function sessionTarget(command: string) {
    return (tokens: readonly string[]) => {
        if (tokens.length !== 1 || tokens[0].startsWith('-'))
            throw new CaxriError(
                'VALIDATION',
                `agent session ${command} requires one <session-id>`,
            );
        return { sessionId: tokens[0] };
    };
}

function renameParameters(tokens: readonly string[]) {
    let sessionId: string | undefined;
    let title: string | undefined;
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        if (token === '--title' && title === undefined && index + 1 < tokens.length) {
            title = tokens[index + 1];
            index += 1;
        } else if (sessionId === undefined && !token.startsWith('-')) sessionId = token;
        else throw new CaxriError('VALIDATION', `Unexpected argument: ${token.split('=', 1)[0]}`);
    }
    if (!sessionId || title === undefined)
        throw new CaxriError(
            'VALIDATION',
            'agent session rename requires <session-id> --title <text>',
        );
    return { sessionId, title };
}

/**
 * Reads `<session-id> [--after <cursor>]` for a page of the creating Session's discussion.
 */
function transcriptParameters(tokens: readonly string[]) {
    const [sessionId, ...rest] = tokens;
    if (!sessionId || sessionId.startsWith('-'))
        throw new CaxriError('VALIDATION', 'agent session transcript requires one <session-id>');
    if (rest.length === 0) return { sessionId };
    if (rest[0] !== '--after' || rest.length !== 2 || !rest[1] || rest[1].startsWith('-'))
        throw new CaxriError('VALIDATION', 'Expected --after <cursor> after the Session ID');
    return { sessionId, after: rest[1] };
}

/**
 * Reads `<session-id> (--text <text> | --prompt-file <path>)` for a relay into another Session.
 */
async function sendParameters(tokens: readonly string[]) {
    let sessionId: string | undefined;
    const values = new Map<string, string>();
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        if (
            (token === '--text' || token === '--prompt-file') &&
            !values.has(token) &&
            index + 1 < tokens.length
        ) {
            values.set(token, tokens[index + 1]);
            index += 1;
        } else if (sessionId === undefined && !token.startsWith('-')) sessionId = token;
        else throw new CaxriError('VALIDATION', `Unexpected argument: ${token.split('=', 1)[0]}`);
    }
    const file = values.get('--prompt-file');
    const text = values.get('--text');
    if (!sessionId || (file === undefined) === (text === undefined))
        throw new CaxriError(
            'VALIDATION',
            'agent session send requires <session-id> and exactly one of --text <text> or --prompt-file <path>',
        );
    return {
        sessionId,
        text:
            file === undefined
                ? text
                : await readBoundedTextFile(
                      file,
                      MAX_AGENT_SESSION_SEND_TEXT_LENGTH * MAX_UTF8_BYTES_PER_CHAR,
                      'Relayed message',
                  ),
    };
}

/**
 * Session actions for a managed Agent: `rename` tidies up Sessions the caller's own Session created with `agent
 * delegate create --new-session`; `archive` and `unarchive` reach any other visible Session in a top-level Project
 * (never the caller's own); `send` relays a message the user asked for into any other visible Session; and `transcript`
 * reads the creating Session's discussion.
 */
export const AGENT_SESSION_COMMANDS: RemoteCommandDefinition[] = [
    {
        kind: 'remote',
        path: ['agent', 'session', 'rename'],
        method: 'agent.session.rename',
        summary: 'Rename a Session your Session created.',
        usage: '<session-id> --title <text>',
        parseParams: renameParameters,
        quietIdKey: 'sessionId',
        requiresAgentEndpoint: true,
    },
    {
        kind: 'remote',
        path: ['agent', 'session', 'archive'],
        method: 'agent.session.archive',
        summary:
            'Archive another visible Session when the user asks, or a Session your Session created once its work is done; the user can restore it from Archived Sessions.',
        usage: '<session-id>',
        parseParams: sessionTarget('archive'),
        quietIdKey: 'sessionId',
        requiresAgentEndpoint: true,
    },
    {
        kind: 'remote',
        path: ['agent', 'session', 'unarchive'],
        method: 'agent.session.unarchive',
        summary: 'Restore another visible archived Session to the top of its Project.',
        usage: '<session-id>',
        parseParams: sessionTarget('unarchive'),
        quietIdKey: 'sessionId',
        requiresAgentEndpoint: true,
    },
    {
        kind: 'remote',
        path: ['agent', 'session', 'send'],
        method: 'agent.session.send',
        summary:
            "Relay a message the user asked you to pass on into another of the user's Sessions, as if they typed it there and pressed Enter.",
        usage: '<session-id> (--text <text> | --prompt-file <path>)',
        parseParams: sendParameters,
        quietIdKey: 'sessionId',
        requiresAgentEndpoint: true,
    },
    {
        kind: 'remote',
        path: ['agent', 'session', 'transcript'],
        method: 'agent.session.transcript',
        summary:
            'Read the discussion of the Session that created yours, a page at a time, when your task brief leaves something unclear.',
        usage: '<session-id> [--after <cursor>]',
        parseParams: transcriptParameters,
        requiresAgentEndpoint: true,
    },
];
