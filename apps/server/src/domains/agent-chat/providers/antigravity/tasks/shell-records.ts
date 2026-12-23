import type { AgentChatItemStatus, AgentChatTask } from '@caxri/protocol';
import { MAX_AGENT_CHAT_OUTPUT_LENGTH, unwrapShellCommand } from '@caxri/protocol';

import { clip, tail } from '../../../chat-items';
import type { ChatTaskHistory } from '../../../chat-provider';
import type { FileTail } from './brain-files';
import {
    antigravityTaskLogPath,
    isSafeAntigravityConversationId,
    isSafeAntigravityTaskKey,
    readTaskLogHistory,
} from './brain-files';

/**
 * Pure records, command matching, title formatting, and disk log history reconstruction shared by
 * `AntigravityShellTasks`.
 */

const DIRECT_TASK_ID_PATTERN = /^([A-Za-z0-9][A-Za-z0-9-]{0,127})\/(task-\d{1,12})$/u;

export interface LiveExecuteCall {
    callId: string;
    command: string;
    summary?: string;
    isDaemon: boolean;
    turnId?: string;
    startedAt: number;
}

export interface PendingTranscriptShell {
    command: string;
    summary?: string;
    isDaemon: boolean;
    expectedStepIndex?: number;
}

export interface TrackedShell {
    id: string;
    itemId?: string;
    turnId?: string;
    command: string;
    summary?: string;
    status: AgentChatTask['status'];
    startedAt: number;
    durationMs?: number;
    exitSummary?: string;
    /**
     * Whether `agy` explicitly confirmed this command runs asynchronously (either `IsDaemon`, the ACP background task
     * notice, or a `transcript.jsonl` `task-<N>` record). Unconfirmed ACP-only promotions settle if their turn is
     * interrupted.
     */
    isConfirmedBackground: boolean;
    diskTaskKey?: string;
    hasDiskLog: boolean;
    hasStreamedDiskLog: boolean;
    logTail: FileTail;
    needsFinalDrain: boolean;
    pendingKill: boolean;
}

function normalizeCommandText(value: string): string {
    return value.replaceAll(/\s+/gu, ' ').trim();
}

/**
 * Matches a command line from `transcript.jsonl` against unlinked candidates: exact normalized command first, then
 * prefix match (for truncated descriptions), and finally the sole candidate when unambiguous.
 */
export function matchUnlinkedByCommand<T extends { command: string }>(
    candidates: readonly T[],
    command: string,
): T | undefined {
    if (candidates.length === 0) return undefined;
    const normalizedTarget = normalizeCommandText(command);
    if (normalizedTarget) {
        const exact = candidates.find(
            (candidate) => normalizeCommandText(candidate.command) === normalizedTarget,
        );
        if (exact) return exact;
        const prefix = candidates.find((candidate) => {
            const candidateNorm = normalizeCommandText(candidate.command);
            return (
                candidateNorm.length > 0 &&
                (candidateNorm.startsWith(normalizedTarget) ||
                    normalizedTarget.startsWith(candidateNorm))
            );
        });
        if (prefix) return prefix;
    }
    return candidates.length === 1 ? candidates[0] : undefined;
}

export function shellTitleAndCommand(
    command: string,
    summary: string | undefined,
): { title: string; command?: string } {
    const trimmedSummary = summary?.trim();
    const trimmedCommand = command.trim();
    if (trimmedSummary && trimmedCommand) {
        return {
            title: clip(trimmedSummary, 1_000),
            command: clip(trimmedCommand, 10_000),
        };
    }
    if (trimmedSummary) return { title: clip(trimmedSummary, 1_000) };
    const unwrapped = unwrapShellCommand(trimmedCommand);
    return { title: clip(unwrapped || trimmedCommand || 'Background command', 1_000) };
}

export function shellItemStatus(status: AgentChatTask['status']): AgentChatItemStatus {
    if (status === 'completed') return 'completed';
    if (status === 'failed') return 'failed';
    if (status === 'stopped') return 'interrupted';
    return 'running';
}

export async function readAntigravityShellLogHistory({
    brainDirectory,
    rootSessionId,
    taskId,
    trackedDiskTaskKey,
}: {
    brainDirectory: string;
    rootSessionId: string | undefined;
    taskId: string;
    trackedDiskTaskKey: string | undefined;
}): Promise<ChatTaskHistory | undefined> {
    let conversationId = rootSessionId;
    let taskKey = trackedDiskTaskKey;
    if (!taskKey) {
        const direct = DIRECT_TASK_ID_PATTERN.exec(taskId);
        if (direct?.[1] && direct[2]) {
            conversationId = direct[1];
            taskKey = direct[2];
        }
    }
    if (
        !conversationId ||
        !taskKey ||
        !isSafeAntigravityConversationId(conversationId) ||
        !isSafeAntigravityTaskKey(taskKey)
    )
        return undefined;

    const log = await readTaskLogHistory(
        antigravityTaskLogPath(brainDirectory, conversationId, taskKey),
    );
    if (!log) return undefined;
    const bounded = tail(log.output, MAX_AGENT_CHAT_OUTPUT_LENGTH);
    const isTruncated = log.truncated || log.output.length > bounded.length;
    return {
        taskId,
        operations: [
            {
                op: 'state',
                state: {
                    output: bounded,
                    ...(isTruncated && { truncated: true }),
                },
            },
        ],
    };
}
