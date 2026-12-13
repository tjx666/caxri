import type {
    AgentChatItem,
    AgentChatModel,
    AgentChatPatchOperation,
    AgentChatResponse,
    AgentChatSnapshot,
} from '@caxri/protocol';
import {
    agentChatImageInputSchema,
    agentChatModelSchema,
    CaxriError,
    MAX_AGENT_CHAT_MODELS,
    MAX_AGENT_CHAT_OUTPUT_LENGTH,
} from '@caxri/protocol';

import { ownedSlice } from '../owned-string';

/**
 * Provider-neutral helpers every Chat provider uses to build projection operations. Provider inputs are untrusted JSON,
 * so readers are defensive and every string is bounded.
 */

type Json = Record<string, unknown>;

/**
 * Turns a projection keeps; older ones are dropped while their items stay until the item budget evicts them.
 */
export const MAX_TRACKED_TURNS = 200;

/**
 * Whether a prompt runs `/compact`. Every Chat provider renders compaction through its live `compacting` operation and
 * settled `compacted` notice rather than as a user message bubble, both live and on history replay.
 */
export function isCompactCommand(text: string): boolean {
    return /^\/compact(?:\s|$)/u.test(text.trim());
}

/**
 * Opens turn `id` as the active one, now: appended to the tracked turns, with the previous turn's plan cleared.
 */
export function startedTurnOperation(
    snapshot: Pick<AgentChatSnapshot, 'turns'>,
    id: string,
): AgentChatPatchOperation {
    return {
        op: 'state',
        state: {
            turns: [
                ...snapshot.turns,
                { id, status: 'running' as const, startedAt: Date.now() },
            ].slice(-MAX_TRACKED_TURNS),
            activeTurnId: id,
            plan: null,
        },
    };
}

export function isRecord(value: unknown): value is Json {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function stringField(value: unknown): string | undefined {
    return typeof value === 'string' && value ? value : undefined;
}

/**
 * Keeps the head of `value`. Chat items outlive the provider record they were read from, so the cut owns its characters
 * instead of pinning the record (see {@link ownedSlice}).
 */
export function clip(value: string, limit: number): string {
    return value.length <= limit ? value : ownedSlice(value, 0, limit);
}

/**
 * A string argument longer than this is cut inside an MCP call's JSON summary, so the summary stays parseable JSON.
 */
const MAX_MCP_ARGUMENT_STRING_LENGTH = 200;

/**
 * An array argument keeps this many items in an MCP call's JSON summary.
 */
const MAX_MCP_ARGUMENT_ARRAY_ITEMS = 10;

function shortenedArgument(value: unknown): unknown {
    if (typeof value === 'string')
        return value.length > MAX_MCP_ARGUMENT_STRING_LENGTH
            ? `${clip(value, MAX_MCP_ARGUMENT_STRING_LENGTH)}…`
            : value;
    if (Array.isArray(value))
        return value.slice(0, MAX_MCP_ARGUMENT_ARRAY_ITEMS).map((item) => shortenedArgument(item));
    if (isRecord(value))
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, shortenedArgument(item)]),
        );
    return value;
}

/**
 * An MCP call's arguments as the JSON its `summary` carries. Clients read them back (the row subject, tracker cards,
 * the expanded argument list), so a long string argument such as an issue description is cut inside the JSON rather
 * than the serialized text being cut mid-token. Only arguments too wide even after that fall back to a plain cut.
 */
export function mcpArgumentsSummary(value: unknown, limit: number): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string') return value ? clip(value, limit) : undefined;
    try {
        const serialized = JSON.stringify(shortenedArgument(value));
        return serialized && serialized !== '{}' ? clip(serialized, limit) : undefined;
    } catch {
        return undefined;
    }
}

/**
 * An MCP call's result text. Unlike command output, whose end shows how it finished, a JSON result leads with what it
 * describes (an issue's identifier and title before its description), so the head is kept.
 */
export function mcpResultText(value: string): string {
    return clip(value, MAX_AGENT_CHAT_OUTPUT_LENGTH);
}

/**
 * A notice the provider wrote, as one item: a failed Hook's 10 KB stack trace once arrived as six 2,000-character
 * notices, each headed "Hook failed", which read as six failures. Text past a command output's bound keeps its head,
 * where a failure states its cause.
 */
export function providerNotice(
    id: string,
    content: string,
    notice: Omit<Extract<AgentChatItem, { type: 'notice' }>, 'id' | 'message' | 'type'>,
): Extract<AgentChatItem, { type: 'notice' }> {
    return { id, type: 'notice', ...notice, message: clip(content, MAX_AGENT_CHAT_OUTPUT_LENGTH) };
}

/**
 * An image original as a provider's record stores it, validated before it reaches a Client.
 */
export const storedChatImageSchema = agentChatImageInputSchema.omit({ thumbnail: true });

/**
 * Input fields a person would name an unmapped tool's call by, in precedence order.
 */
const READABLE_INPUT_FIELDS = [
    'description',
    'summary',
    'title',
    'name',
    'message',
    'query',
    'path',
    'file_path',
    'url',
    'command',
] as const;

function firstLine(value: string): string {
    return value.trim().split('\n', 1)[0]?.trim() ?? '';
}

/**
 * A one-line summary of a tool input no provider table maps: the first line of a field that names the call, else `key:
 * value` for the first scalar field, else nothing. A raw JSON dump (`SendMessage {"to":"a9a7…`) is what a row title
 * must never show.
 */
export function readableToolInputSummary(input: Json, limit: number): string | undefined {
    for (const key of READABLE_INPUT_FIELDS) {
        const value = input[key];
        const line = typeof value === 'string' ? firstLine(value) : '';
        if (line) return clip(line, limit);
    }
    for (const [key, value] of Object.entries(input)) {
        const scalar =
            typeof value === 'string'
                ? firstLine(value)
                : typeof value === 'number' || typeof value === 'boolean'
                  ? String(value)
                  : '';
        if (scalar) return clip(`${key}: ${scalar}`, limit);
    }
    return undefined;
}

/**
 * Keeps the end of `value`, as an owned copy like {@link clip}.
 */
export function tail(value: string, limit: number): string {
    return value.length <= limit ? value : ownedSlice(value, value.length - limit);
}

function prefixedLines(value: string, prefix: '+' | '-'): string[] {
    if (!value) return [];
    return value
        .replace(/\n$/u, '')
        .split('\n')
        .map((line) => `${prefix}${line}`);
}

/**
 * A unified-diff-style body for one replacement, for a provider that reports an edit as old and new text rather than a
 * patch with line numbers. An empty `oldText` reads as a whole-file write.
 */
export function replacementDiff(oldText: string, newText: string): string {
    return ['@@', ...prefixedLines(oldText, '-'), ...prefixedLines(newText, '+')].join('\n');
}

/**
 * Closes an item the provider left open when its turn ended.
 */
export function closeDanglingItem(item: AgentChatItem): AgentChatItem | undefined {
    switch (item.type) {
        case 'agentMessage':
        case 'reasoning': {
            return item.streaming ? { ...item, streaming: false } : undefined;
        }
        case 'command':
        case 'fileChange':
        case 'toolCall': {
            return item.status === 'running' ? { ...item, status: 'interrupted' } : undefined;
        }
        default: {
            return undefined;
        }
    }
}

/**
 * Operations for a provider process that ended: open items close as interrupted, the running turn is interrupted, a
 * compaction stops, and every pending request goes away with the process that asked it.
 */
export function endedSessionOperations(snapshot: AgentChatSnapshot): AgentChatPatchOperation[] {
    const operations: AgentChatPatchOperation[] = [];
    for (const item of snapshot.items) {
        const closed = closeDanglingItem(item);
        if (closed) operations.push({ op: 'upsertItem', item: closed });
    }
    const { activeTurnId } = snapshot;
    operations.push({
        op: 'state',
        state: {
            requests: [],
            activeTurnId: null,
            // A process that died mid-compaction never reports its end; a stale flag would hold the queue forever.
            ...(snapshot.operation === 'compacting' && { operation: null }),
            ...(activeTurnId && {
                turns: snapshot.turns.map((turn) =>
                    turn.id === activeTurnId ? { ...turn, status: 'interrupted' as const } : turn,
                ),
            }),
        },
    });
    return operations;
}

/**
 * Answers for a question request. Skipping is a `cancel` decision from the Client; an empty `answers` map is the
 * provider-neutral "no answer", so the turn continues instead of blocking on the user.
 */
export function questionAnswers(response: AgentChatResponse): Record<string, string[]> {
    if (response.kind === 'answers') return response.answers;
    if (response.decision === 'cancel') return {};
    throw new CaxriError('VALIDATION', 'A question needs answers');
}

/**
 * The prompt text that runs a slash command, for a provider that expands a command typed as a message (Claude Code and
 * Grok Build) exactly as its own terminal UI would.
 */
export function slashCommandPrompt(name: string, arguments_: string | undefined): string {
    return arguments_ ? `/${name} ${arguments_}` : `/${name}`;
}

/**
 * Whether the running provider offers `name`, so a stale Client cannot reach a method the provider never listed.
 */
export function isAgentChatCommandListed(snapshot: AgentChatSnapshot, name: string): boolean {
    return snapshot.commands?.some((command) => command.name === name) ?? false;
}

/**
 * Bounds a provider-listed model to the projection's limits, or drops it when what remains is still invalid (an effort
 * name with unexpected characters, a missing identifier), so one odd entry cannot fail the whole snapshot.
 */
export function boundedChatModels(models: readonly AgentChatModel[]): AgentChatModel[] {
    const bounded: AgentChatModel[] = [];
    for (const model of models) {
        const parsed = agentChatModelSchema.safeParse({
            ...model,
            id: clip(model.id, 200),
            displayName: clip(model.displayName, 200),
            ...(model.description && { description: clip(model.description, 500) }),
            ...(model.resolvedId && { resolvedId: clip(model.resolvedId, 200) }),
            efforts: model.efforts.slice(0, 10),
        });
        if (parsed.success) bounded.push(parsed.data);
        if (bounded.length === MAX_AGENT_CHAT_MODELS) break;
    }
    return bounded;
}

/**
 * The subagent's first prompt line, which is what the user reads as its task.
 */
export function promptTitle(prompt: unknown): string | undefined {
    const line = stringField(prompt)
        ?.split('\n')
        .find((candidate) => candidate.trim());
    return line ? clip(line.trim(), 1_000) : undefined;
}

/**
 * Whether a Chat item tells that a compaction failed: the `compact_error` of a `system/status`, the failed `/compact`
 * command's own output, or either once labeled as Caxri's idle compaction.
 */
export function isCompactionFailureNotice(item: AgentChatItem): boolean {
    if (item.type !== 'notice') return false;
    const { heading } = item;
    return (
        item.id.startsWith('compact-error:') ||
        (heading?.kind === 'event' && heading.event === 'idleCompactionFailed') ||
        (item.kind === 'error' && heading?.kind === 'command' && heading.command === 'compact')
    );
}
