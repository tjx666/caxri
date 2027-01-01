import type { AgentChatItem, AgentChatTurn } from './agent-chat-contract.js';
import { isAgentChatItemVisible } from './agent-chat-presentation.js';
import { isAgentChatWorkItem } from './agent-chat-work.js';

/**
 * Where one fold sits in its turn. A message steered into a running turn starts a new segment, and so do a compaction
 * and any kept intermediate reply that has more work after it, so a turn with several steered prompts or phase replies
 * folds each stretch of work between them on its own. `startedAt` is when the segment's opening boundary arrived and
 * `endedAt` when the next boundary did; the first segment starts with the turn and the last ends with it, so those
 * bounds come from the turn instead (`agentChatFoldTiming`).
 */
export interface AgentChatTurnFoldSegment {
    index: number;
    opensTurn: boolean;
    closesTurn: boolean;
    startedAt?: number;
    endedAt?: number;
}

/**
 * One piece of a finished turn as every Chat client folds it: an item that stays in view (`kept`), or one segment's
 * work and commentary gathered behind its `Worked for` row (`fold`). A turn has at most one `fold` per segment. Every
 * part names its segment, so a client can still place the turn's outcome when the closing segment folded nothing.
 *
 * `isOpenByDefault` marks the closing fold of a turn whose final reply is a single line or missing and that kept no
 * earlier answer in view (see `foldAgentChatTurn`): such a reply ("CI passed, all done.") does not summarize the work,
 * so the work stays in view until the user folds it.
 */
export type AgentChatTurnFoldPart =
    | { kind: 'kept'; item: AgentChatItem; segment: AgentChatTurnFoldSegment }
    | {
          kind: 'fold';
          items: readonly AgentChatItem[];
          segment: AgentChatTurnFoldSegment;
          isOpenByDefault?: true;
      };

/**
 * The longest trimmed reply that still reads as brief.
 */
const BRIEF_REPLY_MAX_LENGTH = 160;

/**
 * Minimum trimmed length for a multi-line message inside a steered segment to stay outside the fold even when the model
 * immediately invokes a tool afterward (for example answering an injected question in depth and starting the fix in the
 * same step). Shorter multi-line skill or planning preambles stay folded.
 */
const STEER_INTERMEDIATE_REPLY_MIN_LENGTH = 400;

/**
 * Whether an Agent message is more than a brief closing line: it spans several lines, or one line longer than
 * {@link BRIEF_REPLY_MAX_LENGTH} characters, since a long single paragraph is an answer, not an acknowledgement.
 */
function isMultiLineMessage(item: AgentChatItem | undefined): boolean {
    if (item?.type !== 'agentMessage') return false;
    const text = item.text.trim();
    return text.includes('\n') || text.length > BRIEF_REPLY_MAX_LENGTH;
}

const TOOL_ACTION_TYPES: ReadonlySet<AgentChatItem['type']> = new Set([
    'command',
    'fileChange',
    'toolCall',
]);

/**
 * Whether an item is a tool execution step rather than a thought, reply, or notice.
 */
function isToolActionItem(item: AgentChatItem): boolean {
    return TOOL_ACTION_TYPES.has(item.type);
}

/**
 * Whether an intermediate Agent message before a segment's closing reply is a substantive user-facing answer that
 * should stay outside the fold:
 *
 * - A multi-line message longer than {@link BRIEF_REPLY_MAX_LENGTH} whose next visible item is not a tool call
 *   (`reasoning`, `agentMessage`, or `notice`), showing the model finished a full execution pass without invoking a
 *   tool (for example waiting on a background task, login/approval, or reactive wakeup inside the same turn).
 * - Inside a steered segment, a multi-line message longer than {@link STEER_INTERMEDIATE_REPLY_MIN_LENGTH} even when a
 *   tool call follows immediately, so an in-depth answer to a steered question is not hidden when the Agent starts
 *   acting on it in the same step.
 *
 * Single-line progress narration and short status pings stay folded.
 */
function isSubstantiveIntermediateReply(
    items: readonly AgentChatItem[],
    index: number,
    isSteeredSegment: boolean,
): boolean {
    const item = items[index];
    if (item.type !== 'agentMessage') return false;
    const text = item.text.trim();
    if (!text.includes('\n')) return false;
    if (
        text.length > BRIEF_REPLY_MAX_LENGTH &&
        index + 1 < items.length &&
        !isToolActionItem(items[index + 1])
    )
        return true;
    return isSteeredSegment && text.length > STEER_INTERMEDIATE_REPLY_MIN_LENGTH;
}

/**
 * The answer a turn gave before its brief final reply: the closing segment's last Agent message of several lines. An
 * Agent that answered, then woke for a background task and closed with one line ("CI on main passed too."), otherwise
 * hid the answer behind the fold, leaving only the one-liner, as T3 Code keeps a superseded attempt's finished reply in
 * view.
 */
function earlierAnswerId(
    items: readonly AgentChatItem[],
    finalReplyId: string | undefined,
): string | undefined {
    for (let index = items.length - 1; index >= 0; index -= 1) {
        const item = items[index];
        if (item.id !== finalReplyId && isMultiLineMessage(item)) return item.id;
    }
    return undefined;
}

/**
 * The id of a turn's final reply: its last visible Agent message. A loop rather than `findLast`, which the phone's
 * ES2022 runtime library does not declare.
 */
export function agentChatFinalReplyId(items: readonly AgentChatItem[]): string | undefined {
    for (let index = items.length - 1; index >= 0; index -= 1) {
        const item = items[index];
        if (item.type === 'agentMessage' && isAgentChatItemVisible(item)) return item.id;
    }
    return undefined;
}

const NO_STEER_REPLIES: ReadonlySet<string> = new Set();

/**
 * The reasoning that opens the Agent's response to each message steered into its turn, when a tool call rather than an
 * Agent message follows it and the steered segment has not produced a substantive text reply (`isMultiLineMessage`). A
 * model sometimes answers a steer only in its thinking and goes straight back to work (or ends with a brief one-line
 * closing), so that thought is the only answer the user gets: a running turn shows it expanded, and a finished turn
 * keeps it out of the fold. Steered messages still waiting for the Agent (`isAwaitingAgent`), or segments that already
 * gave a substantive text reply, leave the opening thought folded as ordinary work.
 */
export function agentChatSteerReplyThoughtIds(
    items: readonly AgentChatItem[],
): ReadonlySet<string> {
    const ids = new Set<string>();
    let pending: string[] | undefined;
    let segmentThoughts: string[] | undefined;
    for (const item of items) {
        if (!isAgentChatItemVisible(item)) continue;
        if (item.type === 'userMessage') {
            if (segmentThoughts) for (const id of segmentThoughts) ids.add(id);
            pending = item.delivery === 'steered' && !item.isAwaitingAgent ? [] : undefined;
            segmentThoughts = undefined;
            continue;
        }
        if (pending) {
            if (item.type === 'reasoning') {
                pending.push(item.id);
                continue;
            }
            if (isAgentChatWorkItem(item) && pending.length > 0) segmentThoughts = pending;
            pending = undefined;
        }
        if (segmentThoughts && isMultiLineMessage(item)) segmentThoughts = undefined;
    }
    if (segmentThoughts) for (const id of segmentThoughts) ids.add(id);
    return ids.size === 0 ? NO_STEER_REPLIES : ids;
}

/**
 * Splits a turn's visible items where a message was steered into it or the conversation was compacted: each such item
 * after the first opens a new segment. A compaction with no work after it (one that ended the turn, or came right
 * before the final reply) stays in its segment, since splitting there would fold nothing and only cost the segment
 * before it the turn's timing and outcome. A turn with neither is one segment.
 */
function turnSegments(
    visible: readonly AgentChatItem[],
    finalReplyId: string | undefined,
): AgentChatItem[][] {
    /**
     * Whether anything foldable follows `index` before the next steered message.
     */
    const isWorkAhead = (index: number): boolean => {
        for (let next = index + 1; next < visible.length; next += 1) {
            const later = visible[next];
            if (later.type === 'userMessage') return false;
            if (later.id === finalReplyId) continue;
            if (later.type === 'notice' && later.kind !== 'retrying') continue;
            return true;
        }
        return false;
    };
    const segments: AgentChatItem[][] = [];
    for (const [index, item] of visible.entries()) {
        const current = segments.at(-1);
        const isOpener =
            index > 0 &&
            (item.type === 'userMessage' ||
                (item.type === 'notice' && item.kind === 'compacted' && isWorkAhead(index)));
        if (!current || isOpener) segments.push([item]);
        else current.push(item);
    }
    return segments;
}

interface SubSegment {
    items: AgentChatItem[];
    isKept: (item: AgentChatItem) => boolean;
    startedAt?: number;
    endedAt?: number;
    isOpenByDefault?: true;
}

/**
 * Splits one coarse segment (bounded by steers or compactions) right after each kept intermediate Agent message that
 * has foldable items both before and after it, so work done before a phase reply folds above it and work done after it
 * folds below it. Skipping splits with no preceding foldable work keeps a turn whose kept reply leads its work on one
 * segment with the turn's own start timing. Kept non-message items (such as Desktop delegation records or notices) stay
 * inside their enclosing sub-segment.
 */
function splitByKeptReplies(
    items: readonly AgentChatItem[],
    isKept: (item: AgentChatItem) => boolean,
    keptReplyIds: ReadonlySet<string>,
    bounds: { startedAt?: number; endedAt?: number; isOpenByDefault?: true },
): SubSegment[] {
    const hasFoldableAfter = (index: number): boolean => {
        for (let next = index + 1; next < items.length; next += 1) {
            if (!isKept(items[next])) return true;
        }
        return false;
    };
    const subSegments: SubSegment[] = [];
    let current: AgentChatItem[] = [];
    let hasFoldableInCurrent = false;
    let startedAt = bounds.startedAt;
    for (const [index, item] of items.entries()) {
        current.push(item);
        if (!isKept(item)) hasFoldableInCurrent = true;
        if (
            hasFoldableInCurrent &&
            item.type === 'agentMessage' &&
            keptReplyIds.has(item.id) &&
            hasFoldableAfter(index)
        ) {
            subSegments.push({
                items: current,
                isKept,
                ...(startedAt !== undefined && { startedAt }),
                ...(item.createdAt !== undefined && { endedAt: item.createdAt }),
            });
            current = [];
            hasFoldableInCurrent = false;
            startedAt = item.createdAt;
        }
    }
    if (current.length > 0) {
        subSegments.push({
            items: current,
            isKept,
            ...(startedAt !== undefined && { startedAt }),
            ...(bounds.endedAt !== undefined && { endedAt: bounds.endedAt }),
            ...(bounds.isOpenByDefault && { isOpenByDefault: true as const }),
        });
    }
    return subSegments;
}

/**
 * Folds a finished turn's visible items the way Codex and T3 Code end a turn. The prompt, the final reply, and the
 * notices (an error, a compaction, an answered question) stay in view; a transient retry notice, the work, and the
 * commentary before the reply fold into one part at the position of the first folded item. A turn with nothing to fold
 * comes back as `kept` parts only. Desktop and the phone share this rule so a turn folds the same on both.
 *
 * A message steered into the running turn splits it, as a steer ends a run in T3 Code: each segment folds its own work
 * and keeps its last Agent message in view as the reply to that steer. One fold for the whole turn would leave the
 * steered messages stacked together and hide every reply but the last.
 *
 * Substantive phase replies inside a segment (`isSubstantiveIntermediateReply`, such as a multi-line reply emitted
 * before a reactive wakeup or an in-depth steered answer) and `earlierAnswerId` stay in view too, and split the
 * segment's work into separate folds before and after each kept reply so later tool calls never jump above an earlier
 * answer.
 *
 * A compaction splits it the same way, so its notice stays between the work done before and after it. A long turn
 * compacted twice otherwise showed both notices back to back below one fold, reading as one compaction repeated. A
 * segment that ends at a compaction keeps no reply in view (its last Agent message is commentary, not an answer) unless
 * it holds the final reply, as when the turn compacted right after answering.
 *
 * A steer the Agent answered only in its thinking (`agentChatSteerReplyThoughtIds`) keeps that thought in view too:
 * folding it once the turn ended hid the only answer the steer got, which then read as ignored.
 *
 * A turn that ended on a one-line reply or none says little about what it did ("CI passed, all done."). Its closing
 * segment keeps its last Agent message of several lines in view as the answer (`earlierAnswerId`); without one, its
 * closing fold is marked `isOpenByDefault` so the work shows until the user folds it.
 *
 * `isAlsoKept` names further items a Client keeps in view; Desktop keeps the commands that created a delegation so the
 * record of delegated work survives the fold. The phone passes nothing and folds exactly as before.
 */
export function foldAgentChatTurn(
    visible: readonly AgentChatItem[],
    finalReplyId: string | undefined,
    isAlsoKept: (item: AgentChatItem) => boolean = () => false,
): AgentChatTurnFoldPart[] {
    const coarseSegments = turnSegments(visible, finalReplyId);
    const steerReplies = agentChatSteerReplyThoughtIds(visible);
    const isReplyBrief = !isMultiLineMessage(visible.find((item) => item.id === finalReplyId));
    const subSegments: SubSegment[] = [];
    for (const [coarseIndex, items] of coarseSegments.entries()) {
        const isLastCoarse = coarseIndex === coarseSegments.length - 1;
        const next = isLastCoarse ? undefined : coarseSegments[coarseIndex + 1][0];
        const replyId = isLastCoarse
            ? finalReplyId
            : next?.type === 'userMessage'
              ? agentChatFinalReplyId(items)
              : undefined;
        const answerId =
            isLastCoarse && isReplyBrief ? earlierAnswerId(items, finalReplyId) : undefined;
        const isSteeredCoarse = items[0]?.type === 'userMessage' && items[0].delivery === 'steered';
        const keptReplyIds = new Set<string>();
        if (replyId !== undefined) {
            keptReplyIds.add(replyId);
            for (const [itemIndex, item] of items.entries()) {
                if (
                    item.id !== replyId &&
                    isSubstantiveIntermediateReply(items, itemIndex, isSteeredCoarse)
                )
                    keptReplyIds.add(item.id);
            }
        }
        if (answerId !== undefined) keptReplyIds.add(answerId);
        if (finalReplyId !== undefined && items.some((item) => item.id === finalReplyId))
            keptReplyIds.add(finalReplyId);
        const isKept = (item: AgentChatItem): boolean =>
            item.type === 'userMessage' ||
            keptReplyIds.has(item.id) ||
            steerReplies.has(item.id) ||
            (item.type === 'notice' && item.kind !== 'retrying') ||
            isAlsoKept(item);
        const hasEarlierSubstantiveReply = [...keptReplyIds].some(
            (id) => id !== finalReplyId && isMultiLineMessage(items.find((item) => item.id === id)),
        );
        subSegments.push(
            ...splitByKeptReplies(items, isKept, keptReplyIds, {
                ...(coarseIndex > 0 &&
                    items[0]?.createdAt !== undefined && { startedAt: items[0].createdAt }),
                ...(next?.createdAt !== undefined && { endedAt: next.createdAt }),
                ...(isLastCoarse &&
                    isReplyBrief &&
                    !hasEarlierSubstantiveReply && { isOpenByDefault: true as const }),
            }),
        );
    }
    return subSegments.flatMap((sub, index) => {
        const segment: AgentChatTurnFoldSegment = {
            index,
            opensTurn: index === 0,
            closesTurn: index === subSegments.length - 1,
            ...(sub.startedAt !== undefined && { startedAt: sub.startedAt }),
            ...(sub.endedAt !== undefined && { endedAt: sub.endedAt }),
        };
        const folded = sub.items.filter((item) => !sub.isKept(item));
        const parts: AgentChatTurnFoldPart[] = [];
        let hasFold = false;
        for (const item of sub.items) {
            if (sub.isKept(item)) {
                parts.push({ kind: 'kept', item, segment });
                continue;
            }
            if (hasFold) continue;
            hasFold = true;
            parts.push({
                kind: 'fold',
                items: folded,
                segment,
                ...(sub.isOpenByDefault && { isOpenByDefault: true as const }),
            });
        }
        return parts;
    });
}

/**
 * How long one fold's segment ran, for its `Worked for` row. A turn nobody steered or compacted keeps the turn's own
 * timing. A segment takes the turn's start or end where it opens or closes the turn, and the arrival times of the
 * steered messages and compaction notices in between; a bound the provider never recorded leaves the duration unknown,
 * so the row says `Worked` without one.
 */
export function agentChatFoldTiming(
    segment: AgentChatTurnFoldSegment,
    turn: Pick<AgentChatTurn, 'durationMs' | 'startedAt'>,
): { durationMs?: number; startedAt?: number; endedAt?: number } {
    const turnEnd =
        turn.startedAt !== undefined && turn.durationMs !== undefined
            ? turn.startedAt + turn.durationMs
            : undefined;
    if (segment.opensTurn && segment.closesTurn)
        return {
            ...(turn.durationMs !== undefined && { durationMs: turn.durationMs }),
            ...(turn.startedAt !== undefined && { startedAt: turn.startedAt }),
            ...(turnEnd !== undefined && { endedAt: turnEnd }),
        };
    const startedAt = segment.opensTurn ? turn.startedAt : segment.startedAt;
    const endedAt = segment.closesTurn ? turnEnd : segment.endedAt;
    return {
        ...(startedAt !== undefined && { startedAt }),
        ...(endedAt !== undefined && { endedAt }),
        ...(startedAt !== undefined &&
            endedAt !== undefined &&
            endedAt >= startedAt && { durationMs: endedAt - startedAt }),
    };
}
