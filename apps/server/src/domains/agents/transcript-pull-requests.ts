import {
    parseAntigravityBackgroundTaskSettled,
    parseAntigravityBackgroundTaskStart,
    unquoteAntigravityTranscriptArgument,
} from './providers/antigravity/conversation/transcript-wire';

export interface TranscriptPullRequestReference {
    number: number;
    owner: string;
    repo: string;
    url: string;
}

/**
 * Pull request links harvested from one Agent transcript. `created` is authoritative: it came back from a `gh pr
 * create` the Agent itself ran. `mentioned` is the most recent link the Agent wrote in its own prose and only matters
 * when the Session never created one (e.g. the user asked the Agent to check on an existing PR).
 *
 * It carries no cursor of its own: `SessionContextService` feeds it from the same incremental pass that harvests every
 * other transcript clue, so a transcript is read once no matter how many clue kinds the product consumes.
 */
export interface TranscriptPullRequestScan {
    created?: TranscriptPullRequestReference;
    mentioned?: TranscriptPullRequestReference;
    /**
     * Claude tool-use ids, Codex call ids, or Antigravity step/task keys of pending `gh pr create` invocations whose
     * result record has not been scanned yet.
     */
    pendingCreateToolUseIds: Set<string>;
}

/**
 * A runaway transcript that keeps invoking `gh pr create` without a result must not grow the pending set forever.
 */
const MAX_PENDING_CREATE_TOOL_USES = 16;
const PULL_REQUEST_URL_PATTERN =
    /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?![\w/])/g;
/**
 * Global flags may sit between `gh` and the subcommand (`gh -R owner/repo pr create`), so the pattern skips any run of
 * dash options, each with an optional space- or `=`-separated value.
 */
const PR_CREATE_COMMAND_PATTERN = /\bgh(?:\s+-[\w-]+(?:[ =]\S+)?)*\s+pr\s+create\b/;
const COMMAND_OUTPUT_SECTION_PATTERN = /^\s*Command output:/mu;

interface AntigravityToolCall {
    args?: unknown;
    name?: unknown;
}

interface TranscriptContentBlock {
    id?: unknown;
    input?: unknown;
    name?: unknown;
    text?: unknown;
    tool_use_id?: unknown;
    type?: unknown;
    content?: unknown;
}

interface TranscriptRecord {
    content?: unknown;
    message?: { content?: unknown };
    payload?: unknown;
    step_index?: unknown;
    tool_calls?: unknown;
    type?: unknown;
}

/**
 * One Codex rollout `response_item` payload; the Agent's shell runs as `function_call`/`function_call_output` pairs
 * keyed by `call_id`, and its prose arrives as an assistant `message` of `output_text` blocks.
 */
interface CodexResponseItem {
    arguments?: unknown;
    call_id?: unknown;
    content?: unknown;
    input?: unknown;
    output?: unknown;
    role?: unknown;
    type?: unknown;
}

export function createTranscriptPullRequestScan(): TranscriptPullRequestScan {
    return { pendingCreateToolUseIds: new Set() };
}

export function resetTranscriptPullRequestScan(scan: TranscriptPullRequestScan): void {
    scan.created = undefined;
    scan.mentioned = undefined;
    scan.pendingCreateToolUseIds.clear();
}

/**
 * Returns the last pull request link in `text`; the CLI prints the created PR URL as its final stdout line, and a later
 * mention in prose is the more current one.
 */
export function lastPullRequestReference(text: string): TranscriptPullRequestReference | undefined {
    let reference: TranscriptPullRequestReference | undefined;
    for (const match of text.matchAll(PULL_REQUEST_URL_PATTERN)) {
        const number = Number(match[3]);
        if (!Number.isSafeInteger(number) || number <= 0) continue;
        reference = { owner: match[1], repo: match[2], number, url: match[0] };
    }
    return reference;
}

function isContentBlock(value: unknown): value is TranscriptContentBlock {
    return typeof value === 'object' && value !== null;
}

function blockText(content: unknown): string {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    let text = '';
    for (const block of content as unknown[]) {
        if (isContentBlock(block) && typeof block.text === 'string') text += `${block.text}\n`;
    }
    return text;
}

function scanAssistantBlocks(blocks: readonly unknown[], scan: TranscriptPullRequestScan): void {
    for (const block of blocks) {
        if (!isContentBlock(block)) continue;
        if (block.type === 'text' && typeof block.text === 'string') {
            const reference = lastPullRequestReference(block.text);
            if (reference) scan.mentioned = reference;
            continue;
        }
        if (block.type !== 'tool_use' || typeof block.id !== 'string') continue;
        const input = block.input as { command?: unknown } | undefined;
        if (typeof input?.command !== 'string' || !PR_CREATE_COMMAND_PATTERN.test(input.command))
            continue;
        rememberPendingCreate(scan, block.id);
    }
}

function rememberPendingCreate(scan: TranscriptPullRequestScan, toolUseId: string): void {
    scan.pendingCreateToolUseIds.add(toolUseId);
    while (scan.pendingCreateToolUseIds.size > MAX_PENDING_CREATE_TOOL_USES) {
        const oldest = scan.pendingCreateToolUseIds.values().next().value;
        if (oldest === undefined) return;
        scan.pendingCreateToolUseIds.delete(oldest);
    }
}

function scanToolResultBlocks(blocks: readonly unknown[], scan: TranscriptPullRequestScan): void {
    for (const block of blocks) {
        if (!isContentBlock(block) || block.type !== 'tool_result') continue;
        if (typeof block.tool_use_id !== 'string') continue;
        if (!scan.pendingCreateToolUseIds.delete(block.tool_use_id)) continue;
        const reference = lastPullRequestReference(blockText(block.content));
        if (reference) scan.created = reference;
    }
}

function scanCodexResponseItem(payload: unknown, scan: TranscriptPullRequestScan): void {
    if (!isContentBlock(payload)) return;
    const item = payload as CodexResponseItem;
    switch (item.type) {
        case 'function_call':
        case 'custom_tool_call': {
            // `exec_command` serializes its arguments as a JSON string; the command text survives escaping intact.
            const invocation = item.type === 'function_call' ? item.arguments : item.input;
            if (typeof invocation !== 'string' || typeof item.call_id !== 'string') return;
            if (PR_CREATE_COMMAND_PATTERN.test(invocation))
                rememberPendingCreate(scan, item.call_id);
            return;
        }
        case 'function_call_output':
        case 'custom_tool_call_output': {
            if (typeof item.call_id !== 'string') return;
            if (!scan.pendingCreateToolUseIds.delete(item.call_id)) return;
            const reference = lastPullRequestReference(blockText(item.output));
            if (reference) scan.created = reference;
            return;
        }
        case 'message': {
            if (item.role !== 'assistant' || !Array.isArray(item.content)) return;
            for (const block of item.content as unknown[]) {
                if (!isContentBlock(block) || block.type !== 'output_text') continue;
                if (typeof block.text !== 'string') continue;
                const reference = lastPullRequestReference(block.text);
                if (reference) scan.mentioned = reference;
            }
            return;
        }
        default:
    }
}

function antigravityStepKey(stepIndex: number): string {
    return `antigravity:step:${stepIndex}`;
}

function antigravityTaskKey(taskKey: string, conversationId?: string): string {
    return conversationId
        ? `antigravity:task:${conversationId}/${taskKey}`
        : `antigravity:task:${taskKey}`;
}

function scanAntigravityPlannerResponse(
    record: TranscriptRecord,
    scan: TranscriptPullRequestScan,
): void {
    if (typeof record.content === 'string') {
        const reference = lastPullRequestReference(record.content);
        if (reference) scan.mentioned = reference;
    }
    if (
        !Array.isArray(record.tool_calls) ||
        typeof record.step_index !== 'number' ||
        !Number.isSafeInteger(record.step_index) ||
        record.step_index < 0
    )
        return;
    for (const [index, entry] of (record.tool_calls as unknown[]).entries()) {
        if (!isContentBlock(entry)) continue;
        const call = entry as AntigravityToolCall;
        if (call.name !== 'run_command' || !isContentBlock(call.args)) continue;
        const command = unquoteAntigravityTranscriptArgument(
            (call.args as { CommandLine?: unknown }).CommandLine,
        );
        if (PR_CREATE_COMMAND_PATTERN.test(command))
            rememberPendingCreate(scan, antigravityStepKey(record.step_index + 1 + index));
    }
}

function scanAntigravityGenericResult(
    record: TranscriptRecord,
    scan: TranscriptPullRequestScan,
): void {
    if (typeof record.step_index !== 'number' || !Number.isSafeInteger(record.step_index)) return;
    if (!scan.pendingCreateToolUseIds.delete(antigravityStepKey(record.step_index))) return;
    if (typeof record.content !== 'string') return;
    const background = parseAntigravityBackgroundTaskStart(record.content);
    if (background) {
        rememberPendingCreate(
            scan,
            antigravityTaskKey(background.taskKey, background.conversationId),
        );
        return;
    }
    const reference = lastPullRequestReference(record.content);
    if (reference) scan.created = reference;
}

function scanAntigravitySystemMessage(
    record: TranscriptRecord,
    scan: TranscriptPullRequestScan,
): void {
    if (scan.pendingCreateToolUseIds.size === 0 || typeof record.content !== 'string') return;
    const settled = parseAntigravityBackgroundTaskSettled(record.content);
    if (!settled) return;
    const exactKey = antigravityTaskKey(settled.taskKey, settled.conversationId);
    let consumed = scan.pendingCreateToolUseIds.delete(exactKey);
    if (!consumed && settled.conversationId)
        consumed = scan.pendingCreateToolUseIds.delete(antigravityTaskKey(settled.taskKey));
    if (!consumed || settled.verb === 'was canceled') return;
    const outputMarker = COMMAND_OUTPUT_SECTION_PATTERN.exec(settled.bodyLines);
    const output = outputMarker
        ? settled.bodyLines.slice(outputMarker.index + outputMarker[0].length)
        : settled.bodyLines;
    const reference = lastPullRequestReference(output);
    if (reference) scan.created = reference;
}

/**
 * Consumes one Claude Code, Codex, or Antigravity transcript line. Only Agent-authored records are inspected: `gh pr
 * create` tool results bind the Session to the PR it delivered, and assistant prose supplies the fallback mention. User
 * prompts (Claude `user` text, Codex `input_text`, Antigravity `USER_INPUT`) and Antigravity `thinking` are skipped so
 * a pasted link never masquerades as the Session's own delivery. Lines without a PR link, a create command, or a
 * pending Antigravity background-task start are rejected before JSON parsing so the incremental scan stays cheap.
 */
export function scanTranscriptPullRequestLine(line: string, scan: TranscriptPullRequestScan): void {
    const mayCreate = line.includes('pr create');
    const mayStartBackgroundCreate =
        scan.pendingCreateToolUseIds.size > 0 && line.includes('background task with task id:');
    if (!mayCreate && !mayStartBackgroundCreate && !line.includes('/pull/')) return;
    let record: TranscriptRecord;
    try {
        record = JSON.parse(line) as TranscriptRecord;
    } catch {
        return;
    }
    if (record.type === 'response_item') {
        scanCodexResponseItem(record.payload, scan);
        return;
    }
    if (record.type === 'PLANNER_RESPONSE') {
        scanAntigravityPlannerResponse(record, scan);
        return;
    }
    if (record.type === 'GENERIC') {
        scanAntigravityGenericResult(record, scan);
        return;
    }
    if (record.type === 'SYSTEM_MESSAGE') {
        scanAntigravitySystemMessage(record, scan);
        return;
    }
    const content: unknown = record.message?.content;
    if (!Array.isArray(content)) return;
    const blocks: readonly unknown[] = content;
    if (record.type === 'assistant') scanAssistantBlocks(blocks, scan);
    else if (record.type === 'user') scanToolResultBlocks(blocks, scan);
}
