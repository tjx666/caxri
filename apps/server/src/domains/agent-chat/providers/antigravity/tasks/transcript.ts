import { basename } from 'node:path';

import type { AgentChatItem } from '@caxri/protocol';
import { MAX_AGENT_CHAT_TEXT_LENGTH } from '@caxri/protocol';

import { clip, isRecord, stringField } from '../../../chat-items';
import { antigravityToolName } from '../tools';

/**
 * Pure codecs for Antigravity's `.system_generated/logs/transcript.jsonl` records: parent-session directives that
 * announce subagent lifecycle events, and child-session `PLANNER_RESPONSE` steps translated into Caxri
 * `AgentChatItem`s.
 */

const GENERIC_HEADER_PREFIX =
    /^(?:(?:Created|Completed) At:[^\n]*\n)*(?:A pre-tool hook changed the arguments of this tool call before it ran\.[^\n]*\n\r?\n)?/u;
const SPAWN_RESULT_LINE = /^Created the following subagent:\r?\n/u;
const CONVERSATION_ID_FIELD = /"conversationId"\s*:\s*"([A-Za-z0-9][A-Za-z0-9-]{0,127})"/u;
const SYSTEM_MESSAGE_WRAPPER_PREFIX =
    /^The following is a <SYSTEM_MESSAGE>[^\n]*\n\r?\n<SYSTEM_MESSAGE>\r?\n/u;
const SYSTEM_MESSAGE_SENDER_RAW = /^\[Message\][^\n]*\bsender=(\S+)/u;
const SYSTEM_MESSAGE_CONTENT_FIELD = /^\[Message\][^\n]*\bcontent=(.*)$/u;
const TASK_SENDER_PATTERN = /^(?:[A-Z0-9][A-Z0-9-]{0,127}\/)?task-\d{1,12}$/iu;
const IDLE_MESSAGE_PATTERN = /^Subagent\s+([A-Z0-9][A-Z0-9-]{0,127})\s+has gone idle\./iu;
const SENDER_PATTERN = /^\[Message\][^\n]*\bsender=([A-Za-z0-9][A-Za-z0-9-]{0,127})(?=\s|$)/u;
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu;
const BACKGROUND_TASK_START_PATTERN =
    /^Tool is running as a background task with task id:\s*(?:([A-Z0-9][A-Z0-9-]{0,127})\/)?(task-\d{1,12})(?=\s|$)/iu;
const BACKGROUND_TASK_LOGS_PATTERN = /^Task logs are available at:/mu;
const BACKGROUND_TASK_SETTLED_PATTERN =
    /^Task id "(?:([A-Z0-9][A-Z0-9-]{0,127})\/)?(task-\d{1,12})" (finished|was canceled|failed) with result:\s*$/iu;
const COMMAND_OUTPUT_SECTION_PATTERN = /^\s*Command output:/mu;
const BACKGROUND_TASK_EXITED_PATTERN = /^\s*Command exited with code (-?\d+)\b/mu;
const BACKGROUND_TASK_DURATION_PATTERN = /^\s*Duration:\s*([0-9hms.\u{B5}u]+)\s*$/mu;
const GO_DURATION_PART_PATTERN = /(\d+(?:\.\d+)?)(ms|[smh])/giu;
const TASK_KEY_EXTRACT_PATTERN = /(?:^|\/)(task-\d{1,12})$/u;
const NON_SHELL_BACKGROUND_TOOLS = new Set(['schedule', 'run_workflow']);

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
    | {
          kind: 'pendingShell';
          command: string;
          summary?: string;
          isDaemon: boolean;
          expectedStepIndex?: number;
      }
    | { kind: 'pendingNonShellTask'; expectedStepIndex?: number }
    | { kind: 'killShell'; taskKey: string }
    | {
          kind: 'shellStarted';
          conversationId?: string;
          taskKey: string;
          description?: string;
          hasLog: boolean;
          stepIndex?: number;
      }
    | {
          kind: 'shellSettled';
          conversationId?: string;
          taskKey: string;
          status: 'completed' | 'failed' | 'stopped';
          exitCode?: number;
          durationMs?: number;
      }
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

/**
 * Extracts `task-<N>` from a full `<conversationId>/task-<N>` or bare `task-<N>` identifier.
 */
export function extractAntigravityTaskKey(rawTaskId: string | undefined): string | undefined {
    if (!rawTaskId) return undefined;
    return TASK_KEY_EXTRACT_PATTERN.exec(rawTaskId.trim())?.[1];
}

function durationUnitMs(unit: string | undefined): number {
    switch (unit) {
        case 'h': {
            return 3_600_000;
        }
        case 'm': {
            return 60_000;
        }
        case 's': {
            return 1_000;
        }
        case 'ms': {
            return 1;
        }
        default: {
            return 0;
        }
    }
}

function parseGoDurationMs(text: string): number | undefined {
    const line = BACKGROUND_TASK_DURATION_PATTERN.exec(text)?.[1];
    if (!line) return undefined;
    let totalMs = 0;
    let isMatched = false;
    for (const part of line.matchAll(GO_DURATION_PART_PATTERN)) {
        const amount = Number(part[1]);
        if (!Number.isFinite(amount) || amount < 0) continue;
        const unit = part[2]?.toLowerCase();
        isMatched = true;
        totalMs += amount * durationUnitMs(unit);
    }
    return isMatched ? Math.round(totalMs) : undefined;
}

function extractBackgroundTaskDescription(content: string): string | undefined {
    const start = /^Task Description:\s*/mu.exec(content);
    if (!start) return undefined;
    const afterLabel = content.slice(start.index + start[0].length);
    const terminator = /\n(?:Task logs are available at:|Log output:)/u.exec(afterLabel);
    const raw = (terminator ? afterLabel.slice(0, terminator.index) : afterLabel).trim();
    return raw ? clip(raw, 10_000) : undefined;
}

function directiveFromParentToolCall(
    call: TranscriptToolCall,
    index: number,
    stepIndex: number | undefined,
): ParentTranscriptDirective | undefined {
    const arguments_ = call.args;
    if (!arguments_) return undefined;
    const expectedStepIndex = stepIndex === undefined ? undefined : stepIndex + 1 + index;
    if (call.name === 'invoke_subagent') {
        const label =
            unquoteTranscriptArgument(arguments_.Role).trim() ||
            unquoteTranscriptArgument(arguments_.TypeName).trim() ||
            'Subagent';
        return {
            kind: 'pendingLabel',
            label,
            ...(expectedStepIndex !== undefined && { expectedStepIndex }),
        };
    }
    if (call.name === 'run_command') {
        const command = unquoteTranscriptArgument(arguments_.CommandLine).trim();
        const summary = unquoteTranscriptArgument(arguments_.toolSummary).trim();
        const rawDaemon = arguments_.IsDaemon;
        const isDaemon =
            rawDaemon === true || unquoteTranscriptArgument(rawDaemon).trim() === 'true';
        return {
            kind: 'pendingShell',
            command,
            ...(summary && { summary }),
            isDaemon,
            ...(expectedStepIndex !== undefined && { expectedStepIndex }),
        };
    }
    if (call.name && NON_SHELL_BACKGROUND_TOOLS.has(call.name)) {
        return {
            kind: 'pendingNonShellTask',
            ...(expectedStepIndex !== undefined && { expectedStepIndex }),
        };
    }
    if (call.name === 'manage_task') {
        const action = unquoteTranscriptArgument(arguments_.Action).trim().toLowerCase();
        if (action === 'kill') {
            const taskKey = extractAntigravityTaskKey(unquoteTranscriptArgument(arguments_.TaskId));
            return taskKey ? { kind: 'killShell', taskKey } : undefined;
        }
        return undefined;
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
 * Parses `SYSTEM_MESSAGE` directives strictly from the envelope header (after the optional wrapper banner) and, for
 * task settlements, metadata lines preceding `Command output:` so arbitrary command stdout or subagent prose cannot
 * spoof `idle`, `stopAll`, `shellSettled`, or exit status.
 */
function parseSystemMessageDirectives(content: string): ParentTranscriptDirective[] {
    const unwrapped = content.replace(SYSTEM_MESSAGE_WRAPPER_PREFIX, '');
    const newlineIndex = unwrapped.indexOf('\n');
    const rawHeaderLine = newlineIndex === -1 ? unwrapped : unwrapped.slice(0, newlineIndex);
    const headerLine = rawHeaderLine.endsWith('\r') ? rawHeaderLine.slice(0, -1) : rawHeaderLine;
    const bodyLines = newlineIndex === -1 ? '' : unwrapped.slice(newlineIndex + 1);
    const rawSender = SYSTEM_MESSAGE_SENDER_RAW.exec(headerLine)?.[1];
    const headerContent = SYSTEM_MESSAGE_CONTENT_FIELD.exec(headerLine)?.[1] ?? headerLine;
    const isSystemSender = !rawSender || rawSender.toLowerCase() === 'system';
    const isTaskSender = !rawSender || TASK_SENDER_PATTERN.test(rawSender);

    if (isSystemSender) {
        const idleId = IDLE_MESSAGE_PATTERN.exec(headerContent)?.[1];
        if (idleId) return [{ kind: 'idle', id: idleId }];
        if (
            headerContent.includes('All your subagents and background tasks have been stopped') ||
            headerContent.includes('stopped due to user force cancellation') ||
            headerContent.includes('stopped due to server restart')
        ) {
            return [{ kind: 'stopAll' }];
        }
    }

    if (isTaskSender) {
        const settledTask = BACKGROUND_TASK_SETTLED_PATTERN.exec(headerContent);
        if (settledTask?.[2] && settledTask[3]) {
            const conversationId = settledTask[1];
            const taskKey = settledTask[2];
            const verb = settledTask[3].toLowerCase();
            const outputMarker = COMMAND_OUTPUT_SECTION_PATTERN.exec(bodyLines);
            const resultMeta = outputMarker ? bodyLines.slice(0, outputMarker.index) : bodyLines;
            const exitMatch = BACKGROUND_TASK_EXITED_PATTERN.exec(resultMeta)?.[1];
            const parsedExit = exitMatch === undefined ? undefined : Number(exitMatch);
            const exitCode =
                parsedExit !== undefined && Number.isSafeInteger(parsedExit)
                    ? parsedExit
                    : undefined;
            const durationMs = parseGoDurationMs(resultMeta);
            const isCanceled =
                verb === 'was canceled' ||
                resultMeta.includes('Tool execution was canceled') ||
                resultMeta.includes('Command was terminated by signal or canceled.');
            const status: 'completed' | 'failed' | 'stopped' = isCanceled
                ? 'stopped'
                : verb === 'failed' || (exitCode !== undefined && exitCode !== 0)
                  ? 'failed'
                  : 'completed';
            return [
                {
                    kind: 'shellSettled',
                    ...(conversationId && { conversationId }),
                    taskKey,
                    status,
                    ...(exitCode !== undefined && { exitCode }),
                    ...(durationMs !== undefined && { durationMs }),
                },
            ];
        }
    }

    const senderId = SENDER_PATTERN.exec(headerLine)?.[1];
    if (senderId && senderId.toLowerCase() !== 'system' && !TASK_SENDER_PATTERN.test(senderId))
        return [{ kind: 'childMessage', id: senderId }];

    return [];
}

/**
 * Extracts subagent and background-shell lifecycle directives from one parent-session transcript entry. `GENERIC`
 * directives anchor after optional leading timestamp/hook banners so quoted text inside synchronous `run_command` or
 * `read_file` output cannot fabricate background tasks or subagents.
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
        const body = content.replace(GENERIC_HEADER_PREFIX, '');
        const marker = SPAWN_RESULT_LINE.exec(body);
        const id = marker
            ? CONVERSATION_ID_FIELD.exec(body.slice(marker[0].length))?.[1]
            : undefined;
        if (id) {
            directives.push({
                kind: 'spawned',
                id,
                ...(entry.stepIndex !== undefined && { stepIndex: entry.stepIndex }),
            });
            return directives;
        }
        const taskStart = BACKGROUND_TASK_START_PATTERN.exec(body);
        if (taskStart?.[2]) {
            const conversationId = taskStart[1];
            const description = extractBackgroundTaskDescription(body);
            directives.push({
                kind: 'shellStarted',
                ...(conversationId && { conversationId }),
                taskKey: taskStart[2],
                ...(description && { description }),
                hasLog: BACKGROUND_TASK_LOGS_PATTERN.test(body),
                ...(entry.stepIndex !== undefined && { stepIndex: entry.stepIndex }),
            });
        }
        return directives;
    }
    if (content && entry.type === 'SYSTEM_MESSAGE') return parseSystemMessageDirectives(content);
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
