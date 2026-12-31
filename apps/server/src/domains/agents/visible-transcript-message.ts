export interface VisibleTranscriptMessage {
    role: 'assistant' | 'user';
    text: string;
    isChunk: boolean;
}

/**
 * What a Chat sends on its own once a used-up plan limit resets (issue #2220), instead of repeating the user's last
 * message. Providers that take a prompt to continue (Claude Code, Antigravity) send this text hidden from the timeline,
 * live and on a history replay, so the turn reads as the Agent continuing rather than the user asking.
 */
export const USAGE_LIMIT_CONTINUE_PROMPT =
    'Your usage limit has reset. Pick up where you left off and continue the work, without repeating steps that are already done.';

/**
 * What a Chat sends on its own after a transient network error interrupts a turn, instead of repeating the user's last
 * message. Providers that take a prompt to continue (Claude Code, Antigravity, Grok Build) send this text hidden from
 * the timeline, live and on a history replay, so the turn reads as the Agent continuing rather than the user asking.
 */
export const NETWORK_ERROR_CONTINUE_PROMPT =
    'The previous turn was interrupted by a temporary network error. Pick up where you left off and continue the work, without repeating steps that are already done.';

/**
 * What a Chat sends on its own after switching to another model because the previous model's quota ran out or reached
 * its 5-hour guard (issue #4339), hidden from the timeline like the other continuation prompts.
 */
export const MODEL_SWITCH_CONTINUE_PROMPT =
    "The previous model's usage limit ran out, so this conversation now continues on another model. Pick up where you left off and continue the work, without repeating steps that are already done.";

/**
 * Whether `text` is one of Caxri's own hidden automatic-continuation prompts, so history replay and automatic Session
 * naming never mistake it for a user request.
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
 * Whether a prompt runs `/compact`. Every Chat provider renders compaction through its live `compacting` operation and
 * settled `compacted` notice rather than as a user message bubble, and automatic Session naming excludes it as a
 * maintenance command.
 */
export function isCompactCommand(text: string): boolean {
    return /^\/compact(?:\s|$)/u.test(text.trim());
}

/**
 * Markers that open an injected instruction envelope rather than something the user or the Agent wrote. Claude Code
 * records a background task completion as a `user` record opening with `<task-notification>`; it is the harness
 * reporting, not a request, so it must never become a Session's naming subject or a search snippet. Timeline projection
 * still classifies it from the raw text before this strip runs.
 */
const INJECTED_BLOCK_PATTERN =
    /^(?:# AGENTS\.md instructions|<environment_context>|<permissions instructions>|<system-reminder>|<INSTRUCTIONS>|<user_instructions>|<user-prompt-submit-hook>|<local-command|<command-name>|<command-message>|<task-notification>)/u;

const INJECTED_MARKER_PATTERN =
    /# AGENTS\.md instructions|<environment_context>|<permissions instructions>|<system-reminder>|<INSTRUCTIONS>|<user_instructions>|<user-prompt-submit-hook>|<local-command|<command-name>|<command-message>|<task-notification>/u;

/**
 * Tool input and output are separate provider blocks, but may carry the same injected envelopes as messages.
 */
export function stripInjectedTranscriptContent(text: string): string {
    if (INJECTED_BLOCK_PATTERN.test(text.trimStart())) return '';
    const marker = INJECTED_MARKER_PATTERN.exec(text);
    return marker ? text.slice(0, marker.index).trimEnd() : text;
}

/**
 * Drops injected envelopes one content block at a time. Providers append an envelope as a sibling block beside genuine
 * text, so testing the joined message only caught an envelope that happened to lead it and let a trailing one through.
 * Session content search returns this text to the Renderer verbatim as a match snippet, so a leaked block is
 * user-visible. Blocks are tested leading-whitespace-insensitively but retained unmodified, because Grok streaming
 * chunks are coalesced by the caller and must keep their own spacing.
 */
function visibleBlockText(blocks: string[]): string {
    return blocks.map(stripInjectedTranscriptContent).filter(Boolean).join('\n');
}

interface ParsedTranscriptMessage {
    content: unknown;
    isGrokChunk: boolean;
    role: string;
}

/**
 * Shared entry parsing for every provider's message record shape (Claude Code JSONL messages, Codex response_item
 * messages, and Grok ACP session/update chunks). Returns the role and raw, un-stripped content so a caller can choose
 * whether to strip injected envelopes (`extractVisibleTranscriptMessage`) or pattern-match them directly
 * (`extractRawUserTranscriptText`, used only to classify a system event before stripping would erase the evidence).
 */
function parseTranscriptMessage(record: unknown): ParsedTranscriptMessage | undefined {
    if (!record || typeof record !== 'object') return;
    const entry = record as {
        method?: string;
        params?: { update?: { sessionUpdate?: string; content?: unknown } };
        type?: string;
        payload?: { type?: string; role?: string; content?: unknown };
        message?: { content?: unknown };
        isMeta?: boolean;
        isSidechain?: boolean;
    };
    if (entry.isMeta || entry.isSidechain) return;
    const update = entry.method === 'session/update' ? entry.params?.update : undefined;
    const isGrokChunk =
        update?.sessionUpdate === 'user_message_chunk' ||
        update?.sessionUpdate === 'agent_message_chunk';
    const message = isGrokChunk
        ? {
              role: update.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant',
              content: [update.content],
          }
        : entry.type === 'response_item' && entry.payload?.type === 'message'
          ? { role: entry.payload.role, content: entry.payload.content }
          : { role: entry.type, content: entry.message?.content };
    if (message.role !== 'user' && message.role !== 'assistant') return;
    return { content: message.content, isGrokChunk, role: message.role };
}

function contentBlocks(content: unknown): string[] {
    return typeof content === 'string'
        ? [content]
        : Array.isArray(content)
          ? content.flatMap((part: unknown) => {
                if (!part || typeof part !== 'object') return [];
                const block = part as { type?: string; text?: unknown };
                return ['text', 'input_text', 'output_text'].includes(block.type ?? '') &&
                    typeof block.text === 'string'
                    ? [block.text]
                    : [];
            })
          : [];
}

/**
 * Shared visible-message boundary for title generation and Session search. Tool bodies, sidechains and injected
 * instructions are excluded before callers truncate or combine text. No transcript data belongs in diagnostics.
 */
export function extractVisibleTranscriptMessage(
    record: unknown,
): VisibleTranscriptMessage | undefined {
    const parsed = parseTranscriptMessage(record);
    if (!parsed) return;
    const rawText = visibleBlockText(contentBlocks(parsed.content));
    const text = parsed.isGrokChunk ? rawText : rawText.trim();
    if (!text) return;
    return { role: parsed.role as 'user' | 'assistant', text, isChunk: parsed.isGrokChunk };
}

/**
 * Raw, envelope-preserving text for a user-turn transcript record. Used only by timeline projection to classify a
 * harness-injected system event (slash-command echo, bash-mode echo, task notification) before
 * `extractVisibleTranscriptMessage` strips those same envelopes away; never exposed outside timeline projection.
 */
export function extractRawUserTranscriptText(record: unknown): string | undefined {
    const parsed = parseTranscriptMessage(record);
    if (parsed?.role !== 'user') return;
    const raw = contentBlocks(parsed.content).join('\n').trim();
    return raw || undefined;
}
