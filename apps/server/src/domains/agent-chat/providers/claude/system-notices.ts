import { randomUUID } from 'node:crypto';

import type { AgentChatItem, AgentChatPatchOperation, AgentChatUsage } from '@caxri/protocol';
import { AGENT_CHAT_PROMPT_SUGGESTION_MAX_LENGTH } from '@caxri/protocol';

import { clipToLength } from '../../../agents';
import { clip, isCompactionFailureNotice, isRecord, stringField } from '../../chat-items';
import type { AgentChatSessionHost } from '../../chat-provider';
import { claudeFeedbackItems } from '../../feedback/claude-feedback';

/**
 * Claude Code frames that show as Chat state or notices rather than conversation content: compaction progress and its
 * result, API retries, and the next-message suggestion. Inputs are untrusted JSON.
 */

type Json = Record<string, unknown>;
type AgentChatNoticeCompaction = NonNullable<
    Extract<AgentChatItem, { type: 'notice' }>['compaction']
>;

type Notice = Extract<AgentChatItem, { type: 'notice' }>;
type NoticeHost = Pick<AgentChatSessionHost, 'apply' | 'lifecycle' | 'read'>;
type RetryCause = NonNullable<Extract<AgentChatItem, { type: 'notice' }>['retry']>['cause'];

/**
 * Whether the active turn already shows a failed compaction. A failed `/compact` reports the same error twice, once as
 * the status's `compact_error` and once as the command's output (verified with Claude Code 2.1.312), and the Chat
 * showed both, one under the other.
 */
function hasCompactionFailure(host: Pick<NoticeHost, 'read'>, turnId: string | undefined): boolean {
    // Outside a turn there is nothing to tie the two reports together, and an older failure must not hide a new one.
    if (!turnId) return false;
    return host
        .read()
        .items.some((item) => item.turnId === turnId && isCompactionFailureNotice(item));
}

/**
 * Only explicit feedback belongs in Chat; successful Hook diagnostics remain internal. Returns the notices it added.
 */
export function applyClaudeFeedback(
    host: NoticeHost,
    message: Json,
    scope: 'agent' | 'session' = 'session',
): Notice[] {
    const turnId = host.read().activeTurnId;
    let items = claudeFeedbackItems(message, turnId, scope);
    if (items.some(isCompactionFailureNotice) && hasCompactionFailure(host, turnId))
        items = items.filter((item) => !isCompactionFailureNotice(item));
    if (items.length > 0) host.apply(items.map((item) => ({ op: 'upsertItem', item })));
    return items;
}

function didClearCompacting(host: NoticeHost): boolean {
    if (host.read().operation !== 'compacting') return false;
    host.apply([{ op: 'state', state: { operation: null } }]);
    return true;
}

/**
 * Marks the Chat compacting from now, unless it already is: a compaction keeps the start it was first marked with.
 * Caxri marks it as soon as it sends `/compact`, since Claude Code may report `status: 'compacting'` only a minute or
 * more later, and until then the Chat looked like an ordinary turn with no sign the compaction was on its way.
 */
export function startClaudeCompacting(host: NoticeHost): void {
    if (host.read().operation === 'compacting') return;
    host.apply([
        { op: 'state', state: { operation: 'compacting', operationStartedAt: Date.now() } },
    ]);
    host.lifecycle({ phase: 'compactionStarted' });
}

/**
 * `system/status`: `compacting` while Claude Code summarizes the conversation, then back to `null` (or `requesting`)
 * with the compaction's result. A failed compaction leaves an error notice, since no `compact_boundary` follows it.
 */
export function onClaudeStatus(host: NoticeHost, message: Json): void {
    if (message.status === 'compacting') {
        startClaudeCompacting(host);
        return;
    }
    const wasCompacting = didClearCompacting(host);
    const error = stringField(message.compact_error);
    if (!error && message.compact_result !== 'failed') return;
    const turnId = host.read().activeTurnId;
    if (hasCompactionFailure(host, turnId)) {
        if (wasCompacting) host.lifecycle({ phase: 'compactionFinished' });
        return;
    }
    host.apply([
        {
            op: 'upsertItem',
            item: {
                id: clip(`compact-error:${stringField(message.uuid) ?? randomUUID()}`, 200),
                ...(turnId && { turnId }),
                type: 'notice',
                kind: 'error',
                message: clip(error ?? 'Claude could not compact the conversation', 2_000),
            },
        },
    ]);
    if (wasCompacting) host.lifecycle({ phase: 'compactionFinished' });
}

/**
 * `system/compact_boundary`: the conversation was compacted. Its notice also stands for the `/compact` command, whose
 * own user message the Chat never shows.
 */
export function onClaudeCompactBoundary(host: NoticeHost, message: Json): void {
    didClearCompacting(host);
    const { activeTurnId: turnId, usage } = host.read();
    const id = clip(`compact:${stringField(message.uuid) ?? randomUUID()}`, 200);
    const compaction = claudeCompaction(message);
    const operations: AgentChatPatchOperation[] = [
        {
            op: 'upsertItem',
            item: {
                id,
                ...(turnId && { turnId }),
                type: 'notice',
                kind: 'compacted',
                ...(compaction && { compaction }),
            },
        },
    ];
    if (usage)
        operations.push({ op: 'state', state: { usage: compactedUsage(usage, compaction) } });
    host.apply(operations);
    host.lifecycle({ phase: 'compactionFinished' });
}

/**
 * The context sizes a compaction reports. The live SDK frame spells them `compact_metadata.pre_tokens`; the transcript
 * Claude Code persists spells them `compactMetadata.preTokens` (verified with Claude Code 2.1.302).
 */
export function claudeCompaction(message: Json): AgentChatNoticeCompaction | undefined {
    const live = isRecord(message.compact_metadata) ? message.compact_metadata : undefined;
    const saved = isRecord(message.compactMetadata) ? message.compactMetadata : undefined;
    const beforeTokens = tokenCount(live?.pre_tokens ?? saved?.preTokens);
    const afterTokens = tokenCount(live?.post_tokens ?? saved?.postTokens);
    const trigger = live?.trigger ?? saved?.trigger;
    const compaction: AgentChatNoticeCompaction = {
        ...(beforeTokens !== undefined && { beforeTokens }),
        ...(afterTokens !== undefined && { afterTokens }),
        ...((trigger === 'manual' || trigger === 'auto') && { trigger }),
    };
    return Object.keys(compaction).length > 0 ? compaction : undefined;
}

/**
 * The usage right after a compaction. The context is now the summary, so the old total would keep suggesting another
 * compaction, and the prompt cache it was written to no longer matches: both cache notices would price a re-read of a
 * conversation that is gone. Without a reported size the total stays until the next response replaces it.
 */
function compactedUsage(
    usage: AgentChatUsage,
    compaction: AgentChatNoticeCompaction | undefined,
): AgentChatUsage {
    const next: AgentChatUsage = { ...usage };
    delete next.cacheRewriteUsd;
    delete next.lastResponseAt;
    if (compaction?.afterTokens !== undefined) {
        next.totalTokens = compaction.afterTokens;
        // The rows described the context before the summary replaced it.
        delete next.breakdown;
    }
    return next;
}

function tokenCount(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
        ? value
        : undefined;
}

/**
 * Why Claude Code retries: `error_status` is null when the request got no response at all (a dropped connection, a
 * timeout), else its `error` category names the failure.
 */
function claudeRetryCause(message: Json): RetryCause {
    if (message.error_status === null) return 'connection';
    switch (message.error) {
        case 'rate_limit': {
            return 'rateLimit';
        }
        case 'overloaded': {
            return 'overloaded';
        }
        case 'server_error': {
            return 'server';
        }
        default: {
            return 'other';
        }
    }
}

function positiveCount(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
        ? value
        : undefined;
}

/**
 * `system/api_retry`: one notice per turn, updated with the latest attempt and its cause.
 */
export function onClaudeApiRetry(host: NoticeHost, message: Json): void {
    const turnId = host.read().activeTurnId;
    if (!turnId) return;
    const attempt = positiveCount(message.attempt);
    const maxAttempts = positiveCount(message.max_retries);
    host.apply([
        {
            op: 'upsertItem',
            item: {
                id: clip(`${turnId}:retry`, 200),
                turnId,
                type: 'notice',
                kind: 'retrying',
                retry: {
                    cause: claudeRetryCause(message),
                    ...(attempt !== undefined && { attempt }),
                    ...(maxAttempts !== undefined && { maxAttempts }),
                },
            },
        },
    ]);
}

/**
 * Stores Claude Code's `prompt_suggestion` (the SDK's `promptSuggestions` option) on the projection for the reply it
 * follows. It arrives after the turn's `result`, at most once per turn; one that lands after the next turn started, or
 * before any reply, describes no current state and is dropped.
 */
export function applyClaudePromptSuggestion(
    host: Pick<NoticeHost, 'apply' | 'read'>,
    message: Json,
): void {
    const { activeTurnId, usage } = host.read();
    const lastResponseAt = usage?.lastResponseAt;
    if (activeTurnId !== undefined || lastResponseAt === undefined) return;
    const text = clipToLength(
        (stringField(message.suggestion) ?? '').trim(),
        AGENT_CHAT_PROMPT_SUGGESTION_MAX_LENGTH,
    );
    if (!text) return;
    host.apply([{ op: 'state', state: { promptSuggestion: { text, lastResponseAt } } }]);
}
/**
 * Claude Code names a failed API request as `API Error: <status> <response body>`, the body being the API's raw JSON
 * (`{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"},"request_id":"req_…"}`). The error
 * notice shows that line as is, so this keeps the status and the API's own message (`API Error: 529 Overloaded`) and
 * drops the JSON around it. Anything else, including a body that is not that JSON, passes through unchanged.
 */
export function readableClaudeError(text: string): string {
    const match = /^API Error: (\d{3}) (\{.*\})\s*$/su.exec(text);
    if (!match) return text;
    try {
        const [, status, json] = match;
        const body: unknown = JSON.parse(json);
        const message =
            isRecord(body) && isRecord(body.error) && typeof body.error.message === 'string'
                ? body.error.message.trim()
                : '';
        return message ? `API Error: ${status} ${message}` : text;
    } catch {
        return text;
    }
}

/**
 * Whether an assistant message is Claude Code's own reply to a request that failed (a used-up plan limit, a dropped
 * connection): it comes from the `<synthetic>` model, never reached the API, and names the failure in `error`. Claude
 * Code fails the turn with the same text right after, so the live Chat shows it only as the turn's error notice and a
 * replayed transcript turns it into one, instead of rendering it as if the model had said it.
 */
export function isClaudeErrorReply(message: Json, error: unknown): boolean {
    return typeof error === 'string' && error !== '' && message.model === '<synthetic>';
}

/**
 * The error notice a replayed {@link isClaudeErrorReply} message stands for. The transcript keeps no `result`, so this
 * reply is the only record that its turn failed. A turn can fail more than once (a retry after a limit), so each reply
 * keys its own notice by `key`, its record's uuid.
 */
export function claudeErrorReplyNotice(
    message: Json,
    turnId: string,
    key: string,
): Extract<AgentChatItem, { type: 'notice' }> | undefined {
    const blocks = Array.isArray(message.content) ? message.content.filter(isRecord) : [];
    const text = blocks
        .flatMap((block) =>
            block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
        )
        .join('\n')
        .trim();
    if (!text) return undefined;
    return {
        id: clip(`${turnId}:error:${key}`, 200),
        turnId,
        type: 'notice',
        kind: 'error',
        message: clip(readableClaudeError(text), 2_000),
    };
}
