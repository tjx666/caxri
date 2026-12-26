import type {
    AgentChatHtmlRenderReference,
    AgentChatItem,
    AgentChatSnapshot,
    AgentChatTurn,
    AgentChatTurnArtifacts,
    AgentChatTurnFoldSegment,
    AgentChatTurnMetrics,
    AgentChatWorkItem,
} from '@caxri/protocol';
import {
    agentChatFinalReplyId,
    agentChatFoldTiming,
    agentChatSteerReplyThoughtIds,
    collectAgentChatTurnArtifacts,
    foldAgentChatTurn,
    isAgentChatAwaitingReply,
    isAgentChatItemVisible,
    isAgentChatWorkItem,
} from '@caxri/protocol';

import type { Translate } from '../../../i18n';
import { isDelegationRecordItem } from '../delegation/agent-chat-delegation-records';
import { agentChatMessageFullTime } from './agent-chat-time';
import type { AgentChatTimelineEntry } from './timeline/agent-chat-timeline-reuse';
import { firstItem, reuseAgentChatTimelineEntries } from './timeline/agent-chat-timeline-reuse';

export type { AgentChatTimelineEntry } from './timeline/agent-chat-timeline-reuse';

type FlatEntry = Exclude<AgentChatTimelineEntry, { kind: 'turn' }>;

const NO_STEER_REPLIES: ReadonlySet<string> = new Set();

function groupWork(
    items: readonly AgentChatItem[],
    finalReplyId?: string,
    isRunning = false,
    steerReplies = NO_STEER_REPLIES,
): FlatEntry[] {
    const entries: FlatEntry[] = [];
    let work: AgentChatWorkItem[] = [];
    let isSteerReply = false;
    const flush = (isOpen = false): void => {
        const first = work.at(0);
        if (first)
            entries.push({
                kind: 'work',
                id: `work:${first.id}`,
                items: work,
                ...(isOpen && { isOpen: true as const }),
                ...(isSteerReply && { isSteerReply: true as const }),
            });
        work = [];
    };
    for (const item of items) {
        if (!isAgentChatItemVisible(item)) continue;
        if (isAgentChatWorkItem(item)) {
            // A steer's reply thought gets its own entry, so it renders as an expanded row instead of joining the
            // collapsed summary of the tool calls after it.
            const isReply = steerReplies.has(item.id);
            if (isReply !== isSteerReply) flush();
            isSteerReply = isReply;
            work.push(item);
            continue;
        }
        flush();
        entries.push({
            kind: 'item',
            item,
            ...(item.id === finalReplyId && { isFinalReply: true }),
        });
    }
    flush(isRunning);
    return entries;
}

/**
 * The fold row's tooltip: when the turn finished, or when it started if its end is unknown.
 */
export function agentChatTurnTimeTooltip(
    entry: Pick<Extract<AgentChatTimelineEntry, { kind: 'turn' }>, 'endedAt' | 'startedAt'>,
    t: Translate,
): string | undefined {
    if (entry.endedAt !== undefined)
        return t('agentChat.fold.finishedAt', {
            time: agentChatMessageFullTime(entry.endedAt, t.locale),
        });
    if (entry.startedAt !== undefined)
        return t('agentChat.fold.startedAt', {
            time: agentChatMessageFullTime(entry.startedAt, t.locale),
        });
    return undefined;
}

/**
 * The semantic tone of a finished turn's fold row: a failed turn is `danger`, a turn that stopped without the user
 * asking `warning`, and a turn the user stopped `stopped`, which keeps the stop glyph in muted ink because nothing went
 * wrong. A turn that completed stays quiet (`undefined`), because a column of green fold rows would be noise.
 */
export function agentChatTurnTone(
    turn: Pick<AgentChatTurn, 'status' | 'stoppedBy'>,
): 'danger' | 'stopped' | 'warning' | undefined {
    if (turn.status === 'failed') return 'danger';
    if (turn.status !== 'interrupted') return undefined;
    return turn.stoppedBy === 'user' ? 'stopped' : 'warning';
}

const WHOLE_TURN: AgentChatTurnFoldSegment = { index: 0, opensTurn: true, closesTurn: true };

/**
 * One fold row. A turn split by steered messages has a row per segment: each times its own segment, and only the
 * closing segment's row carries how the turn ended, since the earlier segments ran on after their reply. The first row
 * keeps the id `turn:<id>` a turn nobody steered has, so its expansion state survives.
 */
function turnEntry(
    turn: AgentChatTurn,
    entries: Extract<AgentChatTimelineEntry, { kind: 'turn' }>['entries'],
    segment: AgentChatTurnFoldSegment = WHOLE_TURN,
    hasOutcome = true,
    isOpenByDefault = false,
): AgentChatTimelineEntry {
    const timing = agentChatFoldTiming(segment, turn);
    return {
        kind: 'turn',
        id: segment.index === 0 ? `turn:${turn.id}` : `turn:${turn.id}:${segment.index}`,
        status: hasOutcome ? turn.status : 'completed',
        ...(hasOutcome && turn.stoppedBy && { stoppedBy: turn.stoppedBy }),
        ...timing,
        ...(hasOutcome && turn.metrics && { metrics: turn.metrics }),
        ...(isOpenByDefault && { isOpenByDefault: true as const }),
        entries,
    };
}

/**
 * A finished turn's work and commentary before the reply fold into a `turn` entry where `foldAgentChatTurn` (shared
 * with the phone) puts the fold, one per segment when messages were steered into the turn; the prompt, the final reply,
 * and its notices stay in view. A stopped turn whose closing segment has nothing to fold (a plain reply cut off, or no
 * reply yet) still gets an empty `turn` entry before that reply, so the transcript says it was stopped and by whom
 * instead of reading as a reply that simply ended there.
 */
function foldTurn(
    items: readonly AgentChatItem[],
    turn: AgentChatTurn,
    finalReplyId: string | undefined,
): AgentChatTimelineEntry[] {
    const visible = items.filter((item) => isAgentChatItemVisible(item));
    // A command that delegated work stays in view as its record; the phone does not pass this and folds it away.
    const parts = foldAgentChatTurn(visible, finalReplyId, isDelegationRecordItem);
    const steerReplies = agentChatSteerReplyThoughtIds(visible);
    const entries: AgentChatTimelineEntry[] = parts.every((part) => part.kind === 'kept')
        ? groupWork(visible, finalReplyId, false, steerReplies)
        : parts.flatMap((part): AgentChatTimelineEntry[] =>
              part.kind === 'kept'
                  ? groupWork([part.item], finalReplyId, false, steerReplies)
                  : [
                        turnEntry(
                            turn,
                            groupWork(part.items, undefined, false, steerReplies),
                            part.segment,
                            part.segment.closesTurn,
                            part.isOpenByDefault,
                        ),
                    ],
          );
    const closing = parts.at(-1)?.segment ?? WHOLE_TURN;
    if (
        turn.status !== 'interrupted' ||
        parts.some((part) => part.kind === 'fold' && part.segment.closesTurn)
    )
        return entries;
    // The closing segment folded nothing, so its outcome row goes before its reply, or at the end without one.
    const opener = parts.find((part) => part.segment.index === closing.index);
    const openerIndex =
        opener?.kind === 'kept'
            ? entries.findIndex(
                  (entry) => entry.kind === 'item' && entry.item.id === opener.item.id,
              )
            : 0;
    const replyIndex = entries.findIndex((entry) => entry.kind === 'item' && entry.isFinalReply);
    return entries.toSpliced(
        replyIndex >= openerIndex ? replyIndex : entries.length,
        0,
        turnEntry(turn, [], closing),
    );
}

/**
 * Compares HTML render refs by value because every `state` patch rebuilds the `turns` array.
 */
function areSameHtmlRenders(
    left: readonly AgentChatHtmlRenderReference[] | undefined,
    right: readonly AgentChatHtmlRenderReference[] | undefined,
): boolean {
    const a = left?.length ? left : undefined;
    const b = right?.length ? right : undefined;
    if (!a && !b) return true;
    if (!a || !b || a.length !== b.length) return false;
    return a.every(
        (render, index) =>
            render.renderId === b[index]?.renderId &&
            render.title === b[index]?.title &&
            render.height === b[index]?.height,
    );
}

/**
 * The last artifacts computed per turn, reused while the turn's items keep their identities and its HTML renders match
 * by value. The projection replaces only the item a patch touches, so a reply streaming in a later turn does not hand
 * every earlier final reply a new `artifacts` object and re-render it.
 */
const artifactsCache = new WeakMap<
    AgentChatItem,
    {
        turnId: string;
        items: readonly AgentChatItem[];
        isPartial: boolean;
        htmlRenders: readonly AgentChatHtmlRenderReference[] | undefined;
        artifacts: AgentChatTurnArtifacts | undefined;
    }
>();

const liveHtmlRendersCache = new WeakMap<
    AgentChatItem,
    {
        turnId: string;
        htmlRenders: readonly AgentChatHtmlRenderReference[];
        artifacts: AgentChatTurnArtifacts;
    }
>();

function turnArtifacts(
    turnId: string,
    items: readonly AgentChatItem[],
    isPartial: boolean,
    htmlRenders: readonly AgentChatHtmlRenderReference[] | undefined,
): AgentChatTurnArtifacts | undefined {
    const first = items.at(0);
    if (!first) return undefined;
    const cached = artifactsCache.get(first);
    if (
        cached?.turnId === turnId &&
        cached.isPartial === isPartial &&
        areSameHtmlRenders(cached.htmlRenders, htmlRenders) &&
        cached.items.length === items.length &&
        cached.items.every((item, index) => item === items[index])
    )
        return cached.artifacts;
    const collected = collectAgentChatTurnArtifacts(turnId, items, htmlRenders);
    const artifacts =
        collected && isPartial ? { ...collected, isPartial: true as const } : collected;
    artifactsCache.set(first, { turnId, items, isPartial, htmlRenders, artifacts });
    return artifacts;
}

function liveHtmlRenderArtifacts(
    turnId: string,
    anchor: AgentChatItem,
    htmlRenders: readonly AgentChatHtmlRenderReference[],
): AgentChatTurnArtifacts {
    const cached = liveHtmlRendersCache.get(anchor);
    if (cached?.turnId === turnId && areSameHtmlRenders(cached.htmlRenders, htmlRenders))
        return cached.artifacts;
    const artifacts: AgentChatTurnArtifacts = {
        turnId,
        files: [],
        memories: [],
        trackers: [],
        htmlRenders,
    };
    liveHtmlRendersCache.set(anchor, { turnId, htmlRenders, artifacts });
    return artifacts;
}

/**
 * Hangs a finished turn's artifacts on its final reply, or appends them after the turn when it has none.
 */
function withTurnArtifacts(
    entries: AgentChatTimelineEntry[],
    artifacts: AgentChatTurnArtifacts | undefined,
): AgentChatTimelineEntry[] {
    if (!artifacts) return entries;
    const replyIndex = entries.findIndex((entry) => entry.kind === 'item' && entry.isFinalReply);
    const reply = replyIndex === -1 ? undefined : entries[replyIndex];
    if (reply?.kind !== 'item')
        return [...entries, { kind: 'artifacts', id: `artifacts:${artifacts.turnId}`, artifacts }];
    return entries.with(replyIndex, { ...reply, artifacts });
}

/**
 * Hangs a finished turn's recorded metrics on its final reply when no fold row shows them: a turn that only answered,
 * with no work to fold, keeps its speed and cost in the reply's action row. A turn without a reply has no footer to
 * carry them.
 */
function withTurnMetrics(
    entries: AgentChatTimelineEntry[],
    metrics: AgentChatTurnMetrics | undefined,
): AgentChatTimelineEntry[] {
    if (!metrics) return entries;
    if (entries.some((entry) => entry.kind === 'turn' && entry.metrics && entry.entries.length > 0))
        return entries;
    const replyIndex = entries.findIndex((entry) => entry.kind === 'item' && entry.isFinalReply);
    const reply = replyIndex === -1 ? undefined : entries[replyIndex];
    if (reply?.kind !== 'item') return entries;
    return entries.with(replyIndex, { ...reply, metrics });
}

/**
 * Builds the rendered timeline from the projection. Items arrive in order and each turn's items are contiguous, so a
 * run of items sharing a `turnId` is one turn. A turn still running (or with no recorded end) stays expanded. Every
 * turn not running ends on its last reply, which is the only one marked `isFinalReply`; a running turn's latest reply
 * may still be followed by more work, so it is not marked until the turn ends.
 *
 * `isTruncated` says older items were dropped before `items`. The first turn then may have lost its start, so its
 * artifacts are marked `isPartial` unless it still opens on its prompt.
 */
export function buildAgentChatTimeline(
    items: readonly AgentChatItem[],
    turns: readonly AgentChatTurn[],
    activeTurnId: string | undefined,
    isTruncated = false,
): AgentChatTimelineEntry[] {
    const turnsById = new Map(turns.map((turn) => [turn.id, turn]));
    const finished = new Map(
        turns
            .filter((turn) => turn.status !== 'running' && turn.id !== activeTurnId)
            .map((turn) => [turn.id, turn]),
    );
    const running = new Set(
        turns.filter((turn) => turn.status === 'running').map((turn) => turn.id),
    );
    if (activeTurnId !== undefined) running.add(activeTurnId);
    const entries: AgentChatTimelineEntry[] = [];
    let start = 0;
    while (start < items.length) {
        const turnId = items[start]?.turnId;
        let end = start + 1;
        while (end < items.length && items[end]?.turnId === turnId) end += 1;
        const segment = items.slice(start, end);
        const turn = turnId === undefined ? undefined : finished.get(turnId);
        const runningTurn =
            turnId !== undefined && running.has(turnId) ? turnsById.get(turnId) : undefined;
        const finalReplyId =
            turnId !== undefined && running.has(turnId)
                ? undefined
                : agentChatFinalReplyId(segment);
        const artifacts =
            turn &&
            turnArtifacts(
                turn.id,
                segment,
                start === 0 && isTruncated && segment[0]?.type !== 'userMessage',
                turn.htmlRenders,
            );
        const folded = turn && withTurnArtifacts(foldTurn(segment, turn, finalReplyId), artifacts);
        if (turn && folded) {
            entries.push(...withTurnMetrics(folded, turn.metrics));
        } else {
            entries.push(
                ...groupWork(
                    segment,
                    finalReplyId,
                    turnId !== undefined && running.has(turnId),
                    agentChatSteerReplyThoughtIds(segment),
                ),
            );
            const anchor = segment.at(0);
            if (anchor && runningTurn?.htmlRenders?.length) {
                entries.push({
                    kind: 'artifacts',
                    id: `artifacts:${runningTurn.id}`,
                    artifacts: liveHtmlRenderArtifacts(
                        runningTurn.id,
                        anchor,
                        runningTurn.htmlRenders,
                    ),
                });
            }
        }
        start = end;
    }
    return reuseAgentChatTimelineEntries(entries);
}

/**
 * Marks the first rendered entry of each turn with that turn's id, so a jump can land where a turn begins even when no
 * prompt opens it (a turn a background task or `/goal` started). A turn split across lists is marked in each; the
 * earliest match in document order is where it begins.
 */
export const AGENT_CHAT_TURN_START_ATTRIBUTE = 'data-agent-chat-turn-start';

/**
 * The turn `entry` belongs to, or `undefined` when it carries no item to tell (a stopped turn's empty fold row).
 */
function agentChatTimelineEntryTurnId(entry: AgentChatTimelineEntry): string | undefined {
    return entry.kind === 'artifacts' ? entry.artifacts.turnId : firstItem(entry)?.turnId;
}

/**
 * The turn `entry` opens in its list (`AGENT_CHAT_TURN_START_ATTRIBUTE`), or `undefined` when it continues the turn of
 * the entry before it.
 */
export function agentChatTurnStartId(
    entry: AgentChatTimelineEntry,
    previous: AgentChatTimelineEntry | undefined,
): string | undefined {
    const turnId = agentChatTimelineEntryTurnId(entry);
    if (turnId === undefined) return undefined;
    return previous && agentChatTimelineEntryTurnId(previous) === turnId ? undefined : turnId;
}

/**
 * The stable React key of one timeline entry.
 */
export function agentChatTimelineEntryKey(entry: AgentChatTimelineEntry): string {
    return entry.kind === 'item' ? entry.item.id : entry.id;
}

/**
 * Whether the running turn still shows nothing after the user's message (`isAgentChatAwaitingReply` in protocol).
 */
export function isAgentChatAwaitingReplyInTimeline(
    snapshot: Pick<AgentChatSnapshot, 'activeTurnId' | 'operation' | 'requests'> | undefined,
    timeline: readonly AgentChatTimelineEntry[],
): boolean {
    const last = timeline.at(-1);
    return isAgentChatAwaitingReply(
        snapshot,
        last?.kind === 'item' && last.item.type === 'userMessage',
    );
}

/**
 * The compaction running now, for the row that holds its place at the end of the timeline: when it started, and whether
 * the timeline ends with a message the Agent has not answered yet, which it reads only once the compaction ends. A
 * `/compact` the user sent is the compaction itself, not a message waiting on it. `undefined` while nothing compacts.
 */
export function agentChatCompactionInTimeline(
    snapshot: Pick<AgentChatSnapshot, 'operation' | 'operationStartedAt'> | undefined,
    timeline: readonly AgentChatTimelineEntry[],
): { startedAt: number | undefined; isAfterUserMessage: boolean } | undefined {
    if (snapshot?.operation !== 'compacting') return undefined;
    const last = timeline.at(-1);
    return {
        startedAt: snapshot.operationStartedAt,
        isAfterUserMessage:
            last?.kind === 'item' &&
            last.item.type === 'userMessage' &&
            !/^\/compact(?:\s|$)/u.test(last.item.text.trimStart()),
    };
}
