/**
 * Shared wire-format helpers for Antigravity's `.system_generated/logs/transcript.jsonl` records: argument unquoting
 * (including truncated JSON-quoted strings in compact logs), `GENERIC` header stripping, background-task start markers,
 * and `SYSTEM_MESSAGE` envelope isolation. Reused by both `SessionContextService` scanners and `AntigravityTasks`.
 */

const TRUNCATED_SUFFIX_PATTERN = /\r?\n<truncated \d+ bytes>$/u;
const INCOMPLETE_UNICODE_ESCAPE_PATTERN = /(?:^|[^\\])(?:\\\\)*\\u[0-9a-fA-F]{0,3}$/u;
const TRAILING_BACKSLASH_RUN_PATTERN = /\\+$/u;

const GENERIC_HEADER_PREFIX =
    /^(?:(?:Created|Completed) At:[^\n]*\n)*(?:A pre-tool hook changed the arguments of this tool call before it ran\.[^\n]*\n\r?\n)?/u;
const SYSTEM_MESSAGE_WRAPPER_PREFIX =
    /^The following is a <SYSTEM_MESSAGE>[^\n]*\n\r?\n<SYSTEM_MESSAGE>\r?\n/u;
const SYSTEM_MESSAGE_SENDER_RAW = /^\[Message\][^\n]*\bsender=(\S+)/u;
const SYSTEM_MESSAGE_CONTENT_FIELD = /^\[Message\][^\n]*\bcontent=(.*)$/u;
const TASK_SENDER_PATTERN = /^(?:[A-Z0-9][A-Z0-9-]{0,127}\/)?task-\d{1,12}$/iu;
const BACKGROUND_TASK_START_PATTERN =
    /^Tool is running as a background task with task id:\s*(?:([A-Z0-9][A-Z0-9-]{0,127})\/)?(task-\d{1,12})(?=\s|$)/iu;
const BACKGROUND_TASK_SETTLED_PATTERN =
    /^Task id "(?:([A-Z0-9][A-Z0-9-]{0,127})\/)?(task-\d{1,12})" (finished|was canceled|failed) with result:\s*$/iu;

export interface AntigravityBackgroundTaskStart {
    body: string;
    conversationId?: string;
    taskKey: string;
}

export interface AntigravitySystemMessageEnvelope {
    headerLine: string;
    bodyLines: string;
    rawSender?: string;
    headerContent: string;
    isSystemSender: boolean;
    isTaskSender: boolean;
}

export interface AntigravityBackgroundTaskSettled {
    conversationId?: string;
    taskKey: string;
    verb: 'finished' | 'was canceled' | 'failed';
    bodyLines: string;
}

function stripIncompleteTrailingEscape(body: string): string {
    const unicodeMatch = INCOMPLETE_UNICODE_ESCAPE_PATTERN.exec(body);
    if (unicodeMatch) {
        const trailing = unicodeMatch[0].match(/\\u[0-9a-fA-F]{0,3}$/u);
        if (trailing) return body.slice(0, body.length - trailing[0].length);
    }
    const slashes = TRAILING_BACKSLASH_RUN_PATTERN.exec(body);
    if (slashes && slashes[0].length % 2 === 1) return body.slice(0, -1);
    return body;
}

/**
 * Unwraps a JSON-encoded string argument emitted by `agy`'s transcript logger (e.g. `"\"Researcher\""` ->
 * `"Researcher"`), including compact-log values truncated mid-string with `\n<truncated N bytes>`.
 */
export function unquoteAntigravityTranscriptArgument(value: unknown): string {
    if (typeof value !== 'string') {
        if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
            return String(value);
        return '';
    }
    const trimmed = value.trim();
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (typeof parsed === 'string') return parsed;
        } catch {
            return trimmed.slice(1, -1);
        }
    }
    if (trimmed.startsWith('"')) {
        const body = trimmed.slice(1).replace(TRUNCATED_SUFFIX_PATTERN, '');
        const safeBody = stripIncompleteTrailingEscape(body);
        try {
            const parsed: unknown = JSON.parse(`"${safeBody}"`);
            if (typeof parsed === 'string') return parsed;
        } catch {
            return body;
        }
    }
    return trimmed;
}

/**
 * Removes leading timestamp and pre-tool-hook banners from a `GENERIC` step's `content` so callers anchor directly on
 * the tool result body instead of matching quoted output.
 */
export function stripAntigravityGenericHeader(content: string): string {
    return content.replace(GENERIC_HEADER_PREFIX, '');
}

/**
 * Parses a background-task start placeholder at the start of a `GENERIC` step's body (after header stripping).
 */
export function parseAntigravityBackgroundTaskStart(
    content: string,
): AntigravityBackgroundTaskStart | undefined {
    const body = stripAntigravityGenericHeader(content);
    const match = BACKGROUND_TASK_START_PATTERN.exec(body);
    if (!match?.[2]) return undefined;
    const conversationId = match[1];
    return {
        body,
        ...(conversationId && { conversationId }),
        taskKey: match[2],
    };
}

/**
 * Isolates a `SYSTEM_MESSAGE` envelope header line from the body below it so arbitrary command stdout or subagent prose
 * cannot spoof sender identity or lifecycle directives.
 */
export function parseAntigravitySystemMessageEnvelope(
    content: string,
): AntigravitySystemMessageEnvelope {
    const unwrapped = content.replace(SYSTEM_MESSAGE_WRAPPER_PREFIX, '');
    const newlineIndex = unwrapped.indexOf('\n');
    const rawHeaderLine = newlineIndex === -1 ? unwrapped : unwrapped.slice(0, newlineIndex);
    const headerLine = rawHeaderLine.endsWith('\r') ? rawHeaderLine.slice(0, -1) : rawHeaderLine;
    const bodyLines = newlineIndex === -1 ? '' : unwrapped.slice(newlineIndex + 1);
    const rawSender = SYSTEM_MESSAGE_SENDER_RAW.exec(headerLine)?.[1];
    const headerContent = SYSTEM_MESSAGE_CONTENT_FIELD.exec(headerLine)?.[1] ?? headerLine;
    const isSystemSender = !rawSender || rawSender.toLowerCase() === 'system';
    const isTaskSender = !rawSender || TASK_SENDER_PATTERN.test(rawSender);
    return {
        headerLine,
        bodyLines,
        ...(rawSender && { rawSender }),
        headerContent,
        isSystemSender,
        isTaskSender,
    };
}

/**
 * Parses a background-task settlement notice strictly from a task/empty-sender `SYSTEM_MESSAGE` envelope header.
 */
export function parseAntigravityBackgroundTaskSettled(
    content: string,
): AntigravityBackgroundTaskSettled | undefined {
    const envelope = parseAntigravitySystemMessageEnvelope(content);
    if (!envelope.isTaskSender) return undefined;
    const match = BACKGROUND_TASK_SETTLED_PATTERN.exec(envelope.headerContent);
    if (!match?.[2] || !match[3]) return undefined;
    const conversationId = match[1];
    const verb = match[3].toLowerCase() as 'finished' | 'was canceled' | 'failed';
    return {
        ...(conversationId && { conversationId }),
        taskKey: match[2],
        verb,
        bodyLines: envelope.bodyLines,
    };
}
