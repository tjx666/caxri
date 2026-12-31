import { Buffer } from 'node:buffer';
import type { FileHandle } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';

import { compactInlineMediaPayloads } from '../inline-media';
import type { AgentTranscriptLocation } from '../transcript-security';
import { openSafeAgentTranscript } from '../transcript-security';
import {
    extractVisibleTranscriptMessage,
    isCompactCommand,
    isHiddenContinuePrompt,
} from '../visible-transcript-message';

export interface TitleMessage {
    role: 'assistant' | 'user';
    text: string;
}

/**
 * Naming material is split so the prompt can separate the Session's subject from its latest activity. Both halves are
 * required: a transcript tail alone renames a Session after whatever the user said last.
 */
export interface AgentTitleContext {
    /**
     * The first user request and the first assistant reply that followed it.
     */
    opening: TitleMessage[];
    /**
     * The newest exchange, excluding anything already reported as the opening.
     */
    recent: TitleMessage[];
}

const CHUNK_BYTES = 64 * 1024;

/**
 * Tool output dominates a transcript, so a byte window near either end holds very few conversation messages. Whole-file
 * scanning is affordable here: it is line-streamed, retains a bounded message set, and runs once per Session behind a
 * model call that costs seconds.
 */
const SCAN_BUDGET_BYTES = 16 * 1024 * 1024;
const OPENING_SCAN_BYTES = 4 * 1024 * 1024;
const RECENT_MESSAGE_LIMIT = 6;

/**
 * A single tool record can occupy megabytes on one line. Line buffering must not follow it: a conversation message is
 * capped well below this, so a record past the limit is discarded instead of held in Server memory. Inline screenshots
 * are collapsed first, because they are what pushes an opening request past the limit.
 */
const MAX_RECORD_CHARS = 256 * 1024;

const TITLE_MESSAGE_CHARS = 1600;

interface ScannedTitleMessage extends TitleMessage {
    /**
     * Grok writes one turn as a run of `*_message_chunk` records, so a chunk is a fragment rather than a message.
     */
    isChunk: boolean;
}

/**
 * Claude Code records a skill or custom prompt command as `<command-message>` markup, while built-in commands such as
 * `/model` or `/effort` start with `<command-name>`. A Session opened by `/add-model gpt 6` has no other user message,
 * so the invocation is restored as the typed command instead of being discarded with the built-ins.
 *
 * `/goal` is the one built-in whose arguments are the user's request: a Session opened by `/goal <condition>` has no
 * other user message, so dropping it with the built-ins left the Session `Untitled` for its whole run.
 */
function restorePromptCommandInvocation(text: string): string | undefined {
    const name = /<command-name>([^<]+)<\/command-name>/u.exec(text)?.[1]?.trim();
    if (!name) return;
    if (name !== '/goal' && !text.startsWith('<command-message>')) return;
    const arguments_ = /<command-args>([\s\S]*?)<\/command-args>/u.exec(text)?.[1]?.trim();
    return arguments_ ? `${name} ${arguments_}` : name;
}

/**
 * Only visible conversation messages are naming material; tools, injected instructions and duplicate events are not.
 */
/**
 * The shared visible-message boundary drops all command markup, so a Claude user record is checked for a prompt command
 * invocation before it reaches that boundary.
 */
function claudePromptCommandInvocation(record: unknown): string | undefined {
    if (!record || typeof record !== 'object') return;
    const entry = record as {
        type?: string;
        message?: { content?: unknown };
        isMeta?: boolean;
        isSidechain?: boolean;
    };
    if (entry.type !== 'user' || entry.isMeta || entry.isSidechain) return;
    const content = entry.message?.content;
    const text =
        typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? content
                    .flatMap((part: unknown) => {
                        const block = part as { type?: string; text?: unknown } | null;
                        return block?.type === 'text' && typeof block.text === 'string'
                            ? [block.text]
                            : [];
                    })
                    .join('\n')
              : '';
    return restorePromptCommandInvocation(text.trim());
}

const IMAGE_BLOCK_TYPES = new Set(['image', 'input_image']);

/**
 * A request that is only a pasted screenshot has no visible text, so the visible-message boundary drops it. Naming
 * needs a user request beside the reply, so without this the Session stayed `Untitled` even after the reply arrived.
 * `<image>` is language-neutral to the title language detection, so the reply still decides the title's language.
 */
function imageOnlyRequest(record: unknown): ScannedTitleMessage | undefined {
    if (!record || typeof record !== 'object') return;
    const entry = record as {
        type?: string;
        payload?: { type?: string; role?: string; content?: unknown };
        message?: { content?: unknown };
        isMeta?: boolean;
        isSidechain?: boolean;
    };
    if (entry.isMeta || entry.isSidechain) return;
    const content =
        entry.type === 'user'
            ? entry.message?.content
            : entry.type === 'response_item' &&
                entry.payload?.type === 'message' &&
                entry.payload.role === 'user'
              ? entry.payload.content
              : undefined;
    if (
        !Array.isArray(content) ||
        content.every(
            (part: unknown) =>
                !IMAGE_BLOCK_TYPES.has((part as { type?: string } | null)?.type ?? ''),
        )
    )
        return;
    return { isChunk: false, role: 'user', text: '<image>' };
}

function isHiddenTitleUserMessage(role: TitleMessage['role'], text: string): boolean {
    return role === 'user' && (isHiddenContinuePrompt(text) || isCompactCommand(text));
}

export function extractAgentTitleMessage(record: unknown): ScannedTitleMessage | undefined {
    const commandInvocation = claudePromptCommandInvocation(record);
    if (commandInvocation) {
        if (isCompactCommand(commandInvocation)) return;
        return {
            isChunk: false,
            role: 'user',
            text: [...commandInvocation].slice(0, TITLE_MESSAGE_CHARS).join(''),
        };
    }
    const message = extractVisibleTranscriptMessage(record) ?? imageOnlyRequest(record);
    if (!message || isHiddenTitleUserMessage(message.role, message.text)) return;
    return {
        isChunk: message.isChunk,
        role: message.role,
        text: [...message.text].slice(0, TITLE_MESSAGE_CHARS).join(''),
    };
}

/**
 * Joins a streaming fragment onto the message it continues, with no separator, the way Session content search coalesces
 * the same records. The character cap belongs to the joined message: capping each fragment would let one Grok turn
 * contribute far more naming material than a Claude or Codex turn.
 */
function appendTitleChunk(message: TitleMessage, text: string): void {
    const remaining = TITLE_MESSAGE_CHARS - [...message.text].length;
    if (remaining > 0) message.text += [...text].slice(0, remaining).join('');
}

interface ScanRange {
    /**
     * A range that does not start at byte 0 begins mid-record; its first partial line carries no usable JSON.
     */
    start: number;
    end: number;
}

function titleScanRanges(size: number): ScanRange[] {
    if (size <= SCAN_BUDGET_BYTES) return [{ end: size, start: 0 }];
    return [
        { end: OPENING_SCAN_BYTES, start: 0 },
        { end: size, start: size - (SCAN_BUDGET_BYTES - OPENING_SCAN_BYTES) },
    ];
}

/**
 * Reads one byte range as whole lines. A shared decoder keeps multi-byte characters intact across chunk boundaries.
 *
 * @yields {string} Each complete line in the range, excluding a leading partial record when the range starts mid-file.
 */
async function* readRangeLines(handle: FileHandle, range: ScanRange): AsyncGenerator<string> {
    const buffer = Buffer.alloc(CHUNK_BYTES);
    const decoder = new StringDecoder('utf8');
    let position = range.start;
    let pending = '';
    /**
     * The next completed line is a fragment: the range opened mid-record, or an oversized record was discarded.
     */
    let isFragmentPending = range.start > 0;
    while (position < range.end) {
        const length = Math.min(CHUNK_BYTES, range.end - position);
        // Each read continues where the previous one stopped, so the reads are inherently sequential.
        // eslint-disable-next-line no-await-in-loop -- sequential-by-offset read, see comment above
        const { bytesRead } = await handle.read(buffer, 0, length, position);
        if (bytesRead === 0) break;
        position += bytesRead;
        pending += decoder.write(buffer.subarray(0, bytesRead));
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        const complete = isFragmentPending && lines.length > 0 ? lines.slice(1) : lines;
        isFragmentPending &&= lines.length === 0;
        if (pending.length > MAX_RECORD_CHARS) pending = compactInlineMediaPayloads(pending);
        if (pending.length > MAX_RECORD_CHARS) {
            pending = '';
            isFragmentPending = true;
        }
        yield* complete;
    }
    pending += decoder.end();
    if (pending && !isFragmentPending) yield pending;
}

function parseTitleMessageLine(line: string): ScannedTitleMessage | undefined {
    try {
        return extractAgentTitleMessage(JSON.parse(line));
    } catch {
        // Incomplete provider writes and unrelated records contribute no naming material.
        return;
    }
}

/**
 * Splits visible messages, oldest first, into the opening request and the latest exchange. Every reader shares it, so a
 * provider whose conversation is not a line-oriented transcript (Antigravity's SQLite record) names its Session from
 * the same material as one that is.
 */
interface TitleContextCollector {
    /**
     * Records one message and returns the retained copy, which a following streaming chunk extends in place. `canOpen`
     * is `false` past the first scan window: a split scan skips the middle of a transcript, so letting the tail fill an
     * empty opening would label the Session's last exchange as its subject.
     */
    add(message: TitleMessage, canOpen: boolean): TitleMessage;
    /**
     * Drops the latest exchange collected so far, for a later scan window that is newer than everything before it.
     */
    resetRecent(): void;
    result(): AgentTitleContext;
}

function createTitleContextCollector(): TitleContextCollector {
    const opening: TitleMessage[] = [];
    let recent: Array<{ index: number; message: TitleMessage }> = [];
    /**
     * Stays below every index until the opening request is found, so a conversation without one keeps its tail.
     */
    let openingStartIndex = -1;
    let index = 0;
    return {
        add(source, canOpen) {
            const message: TitleMessage = {
                role: source.role,
                text: [...source.text].slice(0, TITLE_MESSAGE_CHARS).join(''),
            };
            const current = index++;
            if (
                canOpen &&
                ((opening.length === 0 && message.role === 'user') ||
                    (opening.length === 1 && message.role === 'assistant'))
            ) {
                if (opening.length === 0) openingStartIndex = current;
                opening.push(message);
            } else {
                recent.push({ index: current, message });
                if (recent.length > RECENT_MESSAGE_LIMIT) recent.shift();
            }
            return message;
        },
        resetRecent() {
            recent = [];
        },
        result: () => ({
            opening,
            /**
             * Anything before the opening request predates the Session's subject and is not its latest exchange.
             */
            recent: recent.flatMap((entry) =>
                entry.index > openingStartIndex ? [entry.message] : [],
            ),
        }),
    };
}

/**
 * Naming material from a provider that already decoded its visible conversation messages, oldest first.
 */
export function agentTitleContextFromMessages(
    messages: readonly TitleMessage[],
): AgentTitleContext {
    const collector = createTitleContextCollector();
    for (const message of messages) {
        if (message.text.trim() && !isHiddenTitleUserMessage(message.role, message.text))
            collector.add(message, true);
    }
    return collector.result();
}

/**
 * Bounded, provider-authorized reads stay in Server memory and never enter diagnostics or transport.
 */
export async function readAgentTitleMessages(
    location: AgentTranscriptLocation,
): Promise<AgentTitleContext> {
    const empty: AgentTitleContext = { opening: [], recent: [] };
    const opened = await openSafeAgentTranscript(location);
    if (!opened) return empty;
    try {
        const ranges = titleScanRanges(opened.stats.size);
        const collector = createTitleContextCollector();
        for (const [position, range] of ranges.entries()) {
            const isOpeningWindow = position === 0;
            // A later range is newer than everything before it, so it replaces the latest exchange rather than extending it.
            if (!isOpeningWindow) collector.resetRecent();
            /**
             * The message a following chunk continues. Reset per range: a later range opens mid-file, so its first
             * chunk is not a continuation of anything this scan retained.
             */
            let openChunk: { message: TitleMessage; role: 'assistant' | 'user' } | undefined;
            // Ranges are scanned in file order so the opening is found before the tail is read.
            // eslint-disable-next-line no-await-in-loop -- ordered range scan, see comment above
            for await (const line of readRangeLines(opened.handle, range)) {
                const scanned = parseTitleMessageLine(line);
                if (scanned && scanned.isChunk && openChunk?.role === scanned.role) {
                    appendTitleChunk(openChunk.message, scanned.text);
                } else if (scanned) {
                    const message = collector.add(scanned, isOpeningWindow);
                    openChunk = scanned.isChunk ? { message, role: scanned.role } : undefined;
                }
            }
        }
        return collector.result();
    } finally {
        await opened.handle.close();
    }
}
