import type {
    AgentChatImageInput,
    AgentChatItem,
    AgentChatPatchOperation,
    AgentChatSnapshot,
    AgentChatTurn,
    AgentChatUsageLimit,
} from '@caxri/protocol';
import {
    MAX_AGENT_CHAT_GOAL_OBJECTIVE_LENGTH,
    MAX_AGENT_CHAT_TEXT_LENGTH,
    parseAgentChatGoalArguments,
} from '@caxri/protocol';

import {
    clip,
    closeDanglingItem,
    endedSessionOperations,
    startedTurnOperation,
} from '../../chat-items';
import type { AgentChatExit, ChatLifecycleEvent, ChatProcessEnd } from '../../chat-provider';
import { chatTextDigest } from '../../chat-turn-answer';
import { withCacheRewriteEstimate } from '../../chat-usage';
import type { AcpDialect } from './dialect';
import type { AcpToolCall } from './items';

/**
 * The pure pieces of an ACP turn: the content blocks a `session/prompt` carries, and the projection items and
 * operations a turn's prompts, proposed plan, and end produce. `AcpChatSession` owns when they apply.
 */

export type AcpPromptBlock =
    { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string };

/**
 * A prompt's content blocks: the text first when there is any, then each image.
 */
export function promptBlocks(
    text: string,
    images: readonly AgentChatImageInput[],
): AcpPromptBlock[] {
    return [
        ...(text || images.length === 0 ? [{ type: 'text' as const, text }] : []),
        ...images.map((image) => ({
            type: 'image' as const,
            mimeType: image.mediaType,
            data: image.data,
        })),
    ];
}

/**
 * Extracts a native `/goal <objective>` target when the provider runs goals natively for one prompt turn.
 */
export function nativeGoalObjective(prompt: string): string | undefined {
    const trimmed = prompt.trim();
    if (!trimmed.startsWith('/goal')) return undefined;
    const rest = trimmed.slice('/goal'.length);
    if (rest.length === 0 || !/^\s/u.test(rest)) return undefined;
    const parsed = parseAgentChatGoalArguments(rest.trim());
    if (parsed?.action !== 'set') return undefined;
    return clip(parsed.objective, MAX_AGENT_CHAT_GOAL_OBJECTIVE_LENGTH);
}

/**
 * State patch that activates a native single-turn goal in the snapshot.
 */
function activeGoalOperation(objective: string, startedAt: number): AgentChatPatchOperation {
    return {
        op: 'state',
        state: {
            goal: {
                objective,
                status: 'active',
                tokensUsed: 0,
                timeUsedSeconds: 0,
                updatedAt: startedAt,
                pausable: false,
            },
        },
    };
}

/**
 * Whether a `/goal` slash command is clearing a native goal rather than starting one.
 */
export function isNativeGoalClearCommand(name: string, arguments_: string | undefined): boolean {
    return name === 'goal' && arguments_?.trim().toLowerCase() === 'clear';
}

/**
 * The user message a prompt shows, with the Client's image thumbnails, never the images themselves.
 */
export function userMessageItem(
    id: string,
    turnId: string,
    text: string,
    images: readonly AgentChatImageInput[],
    delivery: Extract<AgentChatItem, { type: 'userMessage' }>['delivery'],
): AgentChatItem {
    return {
        id,
        turnId,
        type: 'userMessage',
        text: clip(text, MAX_AGENT_CHAT_TEXT_LENGTH),
        ...(images.length > 0 && {
            images: images.map((image) => ({ thumbnail: image.thumbnail })),
        }),
        ...(delivery && { delivery }),
    };
}

/**
 * Returns the upsert operation for a proposed-plan reply when a completed plan-mode tool call carries one, which
 * `agentChat.implementPlan` builds from.
 */
export function proposedPlanOperation(
    dialect: Pick<AcpDialect, 'proposedPlan'>,
    snapshot: Pick<AgentChatSnapshot, 'planMode'>,
    turnId: string | undefined,
    call: AcpToolCall,
): AgentChatPatchOperation | undefined {
    if (!turnId || call.status !== 'completed' || snapshot.planMode !== true) return undefined;
    const plan = dialect.proposedPlan?.(call);
    if (!plan) return undefined;
    return {
        op: 'upsertItem',
        item: {
            id: clip(`${call.id}:plan`, 200),
            turnId,
            type: 'agentMessage',
            text: clip(plan, MAX_AGENT_CHAT_TEXT_LENGTH),
            streaming: false,
            proposedPlan: true,
        },
    };
}

/**
 * How a `session/prompt` ended, beyond its status: its result, or the error it failed with and any used-up limit.
 */
export interface AcpTurnDetails {
    result?: unknown;
    error?: string;
    usageLimit?: AgentChatUsageLimit | undefined;
}

export interface AcpTurnEnd {
    turnId: string;
    status: AgentChatTurn['status'];
    durationMs: number;
    isCompaction: boolean;
    clearGoal?: boolean;
    clearUsage?: boolean;
    error?: string;
    usageLimit?: AgentChatUsageLimit | undefined;
    usage?: AgentChatSnapshot['usage'];
}

function resolveAcpCompactionOutcome(
    dialect: Pick<AcpDialect, 'compactionUsageIsStale' | 'isNoOpCompaction'>,
    snapshot: AgentChatSnapshot,
    turnId: string,
    isCompaction: boolean,
    status: AgentChatTurn['status'],
): { isCompletedCompaction: boolean; isNoOpCompaction: boolean; isClearUsage: boolean } {
    const isCompletedCompaction = status === 'completed' && isCompaction;
    const isNoOpCompaction = Boolean(
        isCompletedCompaction &&
        dialect.isNoOpCompaction?.(snapshot.items.filter((item) => item.turnId === turnId)),
    );
    const isClearUsage = Boolean(
        isCompletedCompaction && !isNoOpCompaction && dialect.compactionUsageIsStale,
    );
    return { isCompletedCompaction, isNoOpCompaction, isClearUsage };
}

/**
 * Resolves in-band warning errors into a failed turn status and optional usage-limit metadata when the agent finished
 * `session/prompt` with `end_turn` after streaming an in-band warning chunk.
 */
function resolveAcpTurnOutcome(
    dialect: Pick<AcpDialect, 'inBandTurnError' | 'usageLimitError'>,
    snapshot: AgentChatSnapshot,
    turnId: string,
    status: AgentChatTurn['status'],
    details: AcpTurnDetails,
): { status: AgentChatTurn['status']; details: AcpTurnDetails } {
    if (
        (status !== 'completed' && status !== 'failed') ||
        details.error ||
        !dialect.inBandTurnError
    )
        return { status, details };
    const inBandError = dialect.inBandTurnError(
        snapshot.items.filter((item) => item.turnId === turnId),
    );
    if (!inBandError) return { status, details };
    const usageLimit = dialect.usageLimitError?.(inBandError);
    return {
        status: 'failed',
        details: { ...details, error: inBandError, ...(usageLimit && { usageLimit }) },
    };
}

/**
 * Resolves a finished ACP turn's status, compaction state, and billed usage into the single {@link AcpTurnEnd} record
 * that drives snapshot operations and lifecycle events.
 */
export function resolveAcpFinishedTurn(input: {
    dialect: Pick<
        AcpDialect,
        | 'compactionUsageIsStale'
        | 'inBandTurnError'
        | 'isNoOpCompaction'
        | 'provider'
        | 'usageLimitError'
    >;
    snapshot: AgentChatSnapshot;
    turnId: string;
    startedAt: number;
    isCompaction: boolean;
    goalObjective: string | undefined;
    status: AgentChatTurn['status'];
    details: AcpTurnDetails;
    readUsage: (result: unknown) => AgentChatSnapshot['usage'];
}): {
    end: AcpTurnEnd;
    isCompletedCompaction: boolean;
    isClearUsage: boolean;
    shouldFetchUsageLimit: boolean;
} {
    const durationMs = Date.now() - input.startedAt;
    const resolved = resolveAcpTurnOutcome(
        input.dialect,
        input.snapshot,
        input.turnId,
        input.status,
        input.details,
    );
    const { isCompletedCompaction, isNoOpCompaction, isClearUsage } = resolveAcpCompactionOutcome(
        input.dialect,
        input.snapshot,
        input.turnId,
        input.isCompaction,
        resolved.status,
    );
    const reported = isClearUsage ? undefined : input.readUsage(resolved.details.result);
    const usage =
        reported &&
        withCacheRewriteEstimate(reported, input.snapshot.model, input.dialect.provider);
    return {
        end: {
            ...resolved.details,
            turnId: input.turnId,
            status: resolved.status,
            durationMs,
            isCompaction: input.isCompaction && !isNoOpCompaction,
            ...(input.goalObjective && { clearGoal: true }),
            ...(isClearUsage && { clearUsage: true }),
            ...(usage && { usage }),
        },
        isCompletedCompaction,
        isClearUsage,
        shouldFetchUsageLimit: Boolean(resolved.details.usageLimit && !input.details.usageLimit),
    };
}

/**
 * What opening a turn applies: the new active turn, `operation: 'compacting'` when the turn is a `/compact`, and any
 * native single-turn goal.
 */
export function startedAcpTurnOperations(
    snapshot: Pick<AgentChatSnapshot, 'turns'>,
    turn: {
        turnId: string;
        startedAt: number;
        isCompaction: boolean;
        goalObjective: string | undefined;
    },
): AgentChatPatchOperation[] {
    return [
        startedTurnOperation(snapshot, turn.turnId),
        ...(turn.isCompaction
            ? [
                  {
                      op: 'state' as const,
                      state: {
                          operation: 'compacting' as const,
                          operationStartedAt: turn.startedAt,
                      },
                  },
              ]
            : []),
        ...(turn.goalObjective ? [activeGoalOperation(turn.goalObjective, turn.startedAt)] : []),
    ];
}

/**
 * What ending a turn applies: its dangling items closed (except `keptRunningItemIds`, whose background task outlives
 * the turn), an error notice carrying any used-up limit, a compaction notice, and the turn's status, duration, and
 * usage.
 */
export function finishedTurnOperations(
    snapshot: AgentChatSnapshot,
    end: AcpTurnEnd,
    keptRunningItemIds?: ReadonlySet<string>,
): AgentChatPatchOperation[] {
    const { turnId, status, durationMs, usage } = end;
    const operations: AgentChatPatchOperation[] = [];
    for (const item of snapshot.items) {
        if (item.turnId !== turnId || keptRunningItemIds?.has(item.id)) continue;
        const closed = closeDanglingItem(item);
        if (closed) operations.push({ op: 'upsertItem', item: closed });
    }
    if (end.error)
        operations.push({
            op: 'upsertItem',
            item: {
                id: `${turnId}:error`,
                turnId,
                type: 'notice',
                kind: 'error',
                message: clip(end.error, 2_000),
                ...(end.usageLimit && { usageLimit: end.usageLimit }),
            },
        });
    if (status === 'completed' && end.isCompaction)
        operations.push({
            op: 'upsertItem',
            item: { id: `${turnId}:compacted`, turnId, type: 'notice', kind: 'compacted' },
        });
    operations.push({
        op: 'state',
        state: {
            turns: snapshot.turns.map((existing) =>
                existing.id === turnId ? { ...existing, status, durationMs } : existing,
            ),
            activeTurnId: null,
            ...(snapshot.operation === 'compacting' && { operation: null }),
            ...(end.clearGoal && { goal: null }),
            ...(end.clearUsage ? { usage: null } : usage && { usage }),
        },
    });
    return operations;
}

/**
 * Puts the window and reset time a quota reading names, and the model of another quota group the Chat could continue on
 * (issue #4339), on the usage-limit notice `turnId` failed with, which ended without them so the turn never waited on
 * the reading (issue #4114). Nothing changes when the reading names none, or when a later turn started meanwhile: the
 * Chat moved on, and a refined notice would plan a wait for an old turn.
 */
export function refinedUsageLimitOperations(
    snapshot: AgentChatSnapshot,
    turnId: string,
    usageLimit: AgentChatUsageLimit,
): AgentChatPatchOperation[] {
    if (
        usageLimit.window === 'unknown' &&
        usageLimit.resetsAt === undefined &&
        usageLimit.switchModel === undefined
    )
        return [];
    if (snapshot.turns.at(-1)?.id !== turnId) return [];
    const notice = snapshot.items.find((item) => item.id === `${turnId}:error`);
    if (notice?.type !== 'notice' || !notice.usageLimit) return [];
    const refined = { ...notice.usageLimit, ...usageLimit };
    return [{ op: 'upsertItem', item: { ...notice, usageLimit: refined } }];
}

/**
 * Patch operations applied when an ACP child process exits: closes active turns/items and clears any active goal.
 */
export function endedAcpSessionOperations(
    snapshot: AgentChatSnapshot,
    hasGoal: boolean,
): AgentChatPatchOperation[] {
    return [
        ...endedSessionOperations(snapshot),
        ...(hasGoal ? [{ op: 'state' as const, state: { goal: null } }] : []),
    ];
}

/**
 * Exit summary reported to the owning service when an ACP process ends.
 */
export function acpSessionExitReport(input: {
    end: ChatProcessEnd;
    requested: boolean;
    activeTurnId: string | null | undefined;
    turns: number;
    rejectedRequests: number;
    counters?: { serverRequests: number; droppedFrames: number };
}): AgentChatExit {
    return {
        end: input.end,
        requested: input.requested,
        ...(input.activeTurnId && { activeTurnId: input.activeTurnId }),
        turns: input.turns,
        serverRequests: input.counters?.serverRequests ?? 0,
        rejectedRequests: input.rejectedRequests,
        droppedFrames: input.counters?.droppedFrames ?? 0,
    };
}

/**
 * The lifecycle event a turn's start reports. It carries the digest of the exact text that started the turn, which
 * Agent delegation matches against a delegated child's task pointer, as Claude Code's and Codex's Chats report it.
 */
export function startedTurnEvent(
    agentSessionId: string,
    agentTurnId: string,
    prompt: string,
): ChatLifecycleEvent {
    return {
        phase: 'turnStarted',
        agentSessionId,
        agentTurnId,
        agentPromptDigest: chatTextDigest(prompt),
    };
}

/**
 * The lifecycle event a turn's end reports. A used-up plan limit is the lifecycle's quota failure, as for a Claude Code
 * Chat.
 */
export function finishedTurnEvent(
    agentSessionId: string,
    end: Pick<AcpTurnEnd, 'turnId' | 'status' | 'usageLimit'>,
): ChatLifecycleEvent {
    const agentTurnId = end.turnId;
    if (end.status !== 'failed') return { phase: 'turnFinished', agentSessionId, agentTurnId };
    return {
        phase: 'turnFailed',
        agentSessionId,
        agentTurnId,
        agentFailure: end.usageLimit ? 'billing_error' : 'provider_failed',
    };
}
