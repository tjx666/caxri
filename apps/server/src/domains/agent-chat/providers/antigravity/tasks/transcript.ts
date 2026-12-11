import { basename } from 'node:path';

import type { AgentChatItem } from '@caxri/protocol';
import { MAX_AGENT_CHAT_TEXT_LENGTH } from '@caxri/protocol';

import { clip, isRecord, stringField } from '../../../chat-items';
import { antigravityToolName } from '../items';

/**
 * Pure codecs for Antigravity's `.system_generated/logs/transcript.jsonl` records: parent-session directives that
 * announce subagent lifecycle events, and child-session `PLANNER_RESPONSE` steps translated into Caxri
 * `AgentChatItem`s.
 */

const SPAWN_RESULT_LINE = /^Created the following subagent:/mu;
const CONVERSATION_ID_FIELD = /"conversationId"\s*:\s*"([A-Za-z0-9][A-Za-z0-9-]{0,127})"/u;
const IDLE_MESSAGE_PATTERN = /Subagent\s+([A-Z0-9][A-Z0-9-]{0,127})\s+has gone idle\./iu;
const SENDER_PATTERN = /\[Message\][^\n]*\bsender=([A-Za-z0-9][A-Za-z0-9-]{0,127})(?=\s|$)/u;
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu;

const BASENAME_SUBJECT_KEYS = new Set(['Path', 'path', 'AbsolutePath', 'TargetFile']);
const SUBJECT_ARGUMENT_KEYS = [
    'CommandLine',
    'AbsolutePath',
    'TargetFile',
    'Path',
    'path',
    'DirectoryPath',
    'SearchPath',
    'Pattern',
    'Query',
    'Url',
] as const;

interface TranscriptToolCall {
    name?: string;
    args?: Record<string, unknown>;
}

export interface TranscriptEntry {
    stepIndex?: number;
    type?: string;
    status?: string;
    model?: string;
    inputTokens?: number;
    cacheReadTokens?: number;
    outputTokens?: number;
    content?: string;
    thinking?: string;
    toolCalls?: TranscriptToolCall[];
}

export type ParentTranscriptDirective =
    | { kind: 'clearPendingLabels' }
    | { kind: 'pendingLabel'; label: string; expectedStepIndex?: number }
    | { kind: 'spawned'; id: string; stepIndex?: number }
    | { kind: 'childMessage'; id: string }
    | { kind: 'wake'; id: string }
    | { kind: 'idle'; id: string }
    | { kind: 'stopAll' }
    | { kind: 'stopIds'; ids: string[] };

export interface ChildStepDelta {
    items: AgentChatItem[];
    addedTokens: number;
    addedToolUses: number;
    model?: string;
    lastToolName?: string;
    summary?: string;
    nextStepCursor: number;
    turnEnded?: boolean;
}

function nonNegativeInteger(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
        ? value
        : undefined;
}

/**
 * Unwraps a JSON-encoded string argument emitted by `agy`'s transcript logger (e.g. `"\"Researcher\""` ->
 * `"Researcher"`).
 */
function unquoteTranscriptArgument(value: unknown): string {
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
    return trimmed.startsWith('"') ? trimmed.slice(1) : trimmed;
}

function normalizeArguments(raw: Record<string, unknown> | undefined): Record<string, unknown> {
    if (!raw) return {};
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
        normalized[key] = typeof value === 'string' ? unquoteTranscriptArgument(value) : value;
    }
    return normalized;
}

/**
 * Parses one JSONL line from `.system_generated/logs/transcript.jsonl`, returning `undefined` on malformed input.
 */
export function parseTranscriptLine(line: string): TranscriptEntry | undefined {
    let raw: unknown;
    try {
        raw = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (!isRecord(raw)) return undefined;
    const toolCalls: TranscriptToolCall[] | undefined = Array.isArray(raw.tool_calls)
        ? raw.tool_calls.flatMap((entry) => {
              if (!isRecord(entry)) return [];
              const name = stringField(entry.name);
              const arguments_ = isRecord(entry.args) ? entry.args : undefined;
              return [{ ...(name && { name }), ...(arguments_ && { args: arguments_ }) }];
          })
        : undefined;
    const stepIndex = nonNegativeInteger(raw.step_index);
    const type = stringField(raw.type);
    const status = stringField(raw.status);
    const model = stringField(raw.model);
    const inputTokens = nonNegativeInteger(raw.input_tokens);
    const cacheReadTokens = nonNegativeInteger(raw.cache_read_tokens);
    const outputTokens = nonNegativeInteger(raw.output_tokens);
    const content = typeof raw.content === 'string' ? raw.content : undefined;
    const thinking = typeof raw.thinking === 'string' ? raw.thinking : undefined;
    return {
        ...(stepIndex !== undefined && { stepIndex }),
        ...(type && { type }),
        ...(status && { status }),
        ...(model && { model }),
        ...(inputTokens !== undefined && { inputTokens }),
        ...(cacheReadTokens !== undefined && { cacheReadTokens }),
        ...(outputTokens !== undefined && { outputTokens }),
        ...(content !== undefined && { content }),
        ...(thinking !== undefined && { thinking }),
        ...(toolCalls && toolCalls.length > 0 && { toolCalls }),
    };
}

function directiveFromParentToolCall(
    call: TranscriptToolCall,
    index: number,
    stepIndex: number | undefined,
): ParentTranscriptDirective | undefined {
    const arguments_ = call.args;
    if (!arguments_) return undefined;
    if (call.name === 'invoke_subagent') {
        const label =
            unquoteTranscriptArgument(arguments_.Role).trim() ||
            unquoteTranscriptArgument(arguments_.TypeName).trim() ||
            'Subagent';
        const expectedStepIndex = stepIndex === undefined ? undefined : stepIndex + 1 + index;
        return {
            kind: 'pendingLabel',
            label,
            ...(expectedStepIndex !== undefined && { expectedStepIndex }),
        };
    }
    if (call.name === 'send_message') {
        const recipient = unquoteTranscriptArgument(arguments_.Recipient).trim();
        return recipient ? { kind: 'wake', id: recipient } : undefined;
    }
    if (call.name === 'manage_subagents') {
        const action = unquoteTranscriptArgument(arguments_.Action).trim();
        if (action === 'kill_all') return { kind: 'stopAll' };
        if (action === 'kill') {
            const ids = [
                ...new Set(
                    unquoteTranscriptArgument(arguments_.ConversationIds)
                        .matchAll(UUID_PATTERN)
                        .map((match) => match[0])
                        .filter(Boolean),
                ),
            ];
            return ids.length > 0 ? { kind: 'stopIds', ids } : undefined;
        }
    }
    return undefined;
}

/**
 * Extracts subagent lifecycle directives from one parent-session transcript entry.
 */
export function parseParentTranscriptEntry(entry: TranscriptEntry): ParentTranscriptDirective[] {
    if (entry.type === 'USER_INPUT') return [{ kind: 'clearPendingLabels' }];
    const directives: ParentTranscriptDirective[] = [];
    if (entry.type === 'PLANNER_RESPONSE') {
        directives.push({ kind: 'clearPendingLabels' });
        const toolCalls = entry.toolCalls ?? [];
        for (const [index, call] of toolCalls.entries()) {
            const directive = directiveFromParentToolCall(call, index, entry.stepIndex);
            if (directive) directives.push(directive);
        }
        return directives;
    }
    const content = entry.content ?? '';
    if (entry.type === 'GENERIC') {
        const marker = SPAWN_RESULT_LINE.exec(content);
        const id = marker
            ? CONVERSATION_ID_FIELD.exec(content.slice(marker.index + marker[0].length))?.[1]
            : undefined;
        if (id) {
            directives.push({
                kind: 'spawned',
                id,
                ...(entry.stepIndex !== undefined && { stepIndex: entry.stepIndex }),
            });
        }
        return directives;
    }
    if (content && entry.type === 'SYSTEM_MESSAGE') {
        const idleId = IDLE_MESSAGE_PATTERN.exec(content)?.[1];
        if (idleId) {
            directives.push({ kind: 'idle', id: idleId });
        } else if (
            content.includes('All your subagents and background tasks have been stopped') ||
            content.includes('stopped due to user force cancellation') ||
            content.includes('stopped due to server restart')
        ) {
            directives.push({ kind: 'stopAll' });
        } else {
            const senderId = SENDER_PATTERN.exec(content)?.[1];
            if (senderId && senderId.toLowerCase() !== 'system')
                directives.push({ kind: 'childMessage', id: senderId });
        }
    }
    return directives;
}

function toolSubject(name: string, arguments_: Record<string, unknown>): string | undefined {
    for (const key of SUBJECT_ARGUMENT_KEYS) {
        const value = arguments_[key];
        if (typeof value !== 'string') continue;
        const trimmed = value.trim();
        if (!trimmed) continue;
        if (BASENAME_SUBJECT_KEYS.has(key)) return basename(trimmed);
        return clip(trimmed.replaceAll(/\s+/gu, ' '), 160);
    }
    if (name === 'post_message' && typeof arguments_.text === 'string') {
        const trimmed = arguments_.text.trim();
        if (trimmed) return clip(trimmed.replaceAll(/\s+/gu, ' '), 160);
    }
    return undefined;
}

function mapChildToolCall(
    childId: string,
    stepIndex: number,
    index: number,
    call: TranscriptToolCall,
): { item: AgentChatItem; toolName: string } {
    const trimmedName = call.name?.trim();
    const rawName = trimmedName && trimmedName.length > 0 ? trimmedName : 'tool';
    const mappedName = antigravityToolName(rawName);
    const arguments_ = normalizeArguments(call.args);
    const id = clip(`${childId}:s${stepIndex}:t${index}`, 200);
    if (rawName === 'run_command') {
        const command =
            (typeof arguments_.CommandLine === 'string' && arguments_.CommandLine.trim()) ||
            mappedName;
        return {
            toolName: mappedName,
            item: {
                id,
                type: 'command',
                command: clip(command, MAX_AGENT_CHAT_TEXT_LENGTH),
                output: '',
                status: 'completed',
            },
        };
    }
    const subject = toolSubject(rawName, arguments_);
    return {
        toolName: mappedName,
        item: {
            id,
            type: 'toolCall',
            name: clip(mappedName, 200),
            // The contract names this field `summary`; a `subject` key fails the strict item schema and drops the patch.
            ...(subject && { summary: clip(subject, 500) }),
            status: 'completed',
        },
    };
}

/**
 * Translates a batch of newly appended child-transcript lines into `AgentChatItem`s and usage deltas.
 */
export function decodeChildTranscriptLines(
    childId: string,
    lines: readonly string[],
    stepCursor: number,
): ChildStepDelta {
    const items: AgentChatItem[] = [];
    let addedTokens = 0;
    let addedToolUses = 0;
    let model: string | undefined;
    let lastToolName: string | undefined;
    let summary: string | undefined;
    let nextStepCursor = stepCursor;
    let turnEnded: boolean | undefined;

    for (const line of lines) {
        const entry = parseTranscriptLine(line);
        if (!entry) continue;
        addedTokens +=
            (entry.inputTokens ?? 0) + (entry.cacheReadTokens ?? 0) + (entry.outputTokens ?? 0);
        if (entry.model) model = entry.model;
        if (entry.type !== 'PLANNER_RESPONSE') {
            turnEnded = false;
            continue;
        }
        const stepIndex = entry.stepIndex ?? nextStepCursor;
        nextStepCursor = Math.max(nextStepCursor, stepIndex + 1);
        const toolCalls = entry.toolCalls ?? [];
        turnEnded = entry.status !== 'RUNNING' && toolCalls.length === 0;

        const thinking = entry.thinking?.trim();
        if (thinking) {
            items.push({
                id: clip(`${childId}:s${stepIndex}:thought`, 200),
                type: 'reasoning',
                text: clip(thinking, MAX_AGENT_CHAT_TEXT_LENGTH),
                streaming: false,
            });
        }
        for (const [index, call] of toolCalls.entries()) {
            const mapped = mapChildToolCall(childId, stepIndex, index, call);
            items.push(mapped.item);
            lastToolName = mapped.toolName;
            addedToolUses += 1;
        }
        const content = entry.content?.trim();
        if (content) {
            items.push({
                id: clip(`${childId}:s${stepIndex}:message`, 200),
                type: 'agentMessage',
                text: clip(content, MAX_AGENT_CHAT_TEXT_LENGTH),
                streaming: false,
            });
            summary = clip(content.replaceAll(/\s+/gu, ' '), 200);
        }
    }

    return {
        items,
        addedTokens,
        addedToolUses,
        ...(model && { model }),
        ...(lastToolName && { lastToolName }),
        ...(summary && { summary }),
        nextStepCursor,
        ...(turnEnded !== undefined && { turnEnded }),
    };
}
