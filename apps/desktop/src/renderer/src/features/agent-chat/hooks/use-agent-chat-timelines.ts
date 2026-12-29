import { useMemo } from 'react';

import type { AgentChatOlderHistory, AgentChatSnapshot } from '@caxri/protocol';
import { hasOlderAgentChatHistory, splitAgentChatHistory } from '@caxri/protocol';

import { useTranslation } from '../../../i18n';
import type { AgentChatRailMark } from '../rail/agent-chat-rail-marks';
import { agentChatRailMarks, sampleAgentChatRailMarks } from '../rail/agent-chat-rail-marks';
import type { AgentChatSettledChunk } from '../transcript/agent-chat-settled-chunks';
import { agentChatSettledChunks } from '../transcript/agent-chat-settled-chunks';
import { agentChatDayBreaks } from '../transcript/agent-chat-time';
import type { AgentChatTimelineEntry } from '../transcript/agent-chat-timeline';
import { buildAgentChatTimeline } from '../transcript/agent-chat-timeline';

/**
 * What a Chat pane renders: the history read back as settled chunks, the live timeline after it, and the day breaks and
 * rail marks that span both.
 */
export function useAgentChatTimelines(
    snapshot: AgentChatSnapshot | undefined,
    history: AgentChatOlderHistory,
): {
    settledChunks: readonly AgentChatSettledChunk[];
    timeline: AgentChatTimelineEntry[];
    dayBreaks: ReturnType<typeof agentChatDayBreaks>;
    railMarks: readonly AgentChatRailMark[];
    /**
     * Every loaded user message in transcript order (unsampled), searched when filtering the message rail.
     */
    allRailMarks: readonly AgentChatRailMark[];
} {
    const { t } = useTranslation();
    const items = snapshot?.items;
    const turns = snapshot?.turns;
    const activeTurnId = snapshot?.activeTurnId;
    /**
     * Whether items older than the live timeline exist that this pane has not read, or cannot read at all. History read
     * back up to an earlier turn gives the first live turn its start again.
     */
    const isTruncated =
        hasOlderAgentChatHistory(history, snapshot) || (history.isLoaded && history.truncated);
    const { items: olderItems, turns: olderTurns } = history;
    const liveTurnId = items?.[0]?.turnId;
    const { settled, carried } = useMemo(
        () => splitAgentChatHistory(olderItems, liveTurnId),
        [olderItems, liveTurnId],
    );
    /**
     * History read back renders apart from the live projection: it never changes while the conversation streams, so a
     * patch rebuilds and reconciles only the live part however far back the reader went.
     */
    const settledChunks = useMemo(
        () => agentChatSettledChunks(settled, olderTurns),
        [settled, olderTurns],
    );
    const isFirstTurnCut = settled.length === 0 && isTruncated;
    const timeline = useMemo(() => {
        if (!items || !turns) return [];
        if (carried.length === 0)
            return buildAgentChatTimeline(items, turns, activeTurnId, isFirstTurnCut);
        const carriedTurn = olderTurns.find((turn) => turn.id === liveTurnId);
        return buildAgentChatTimeline(
            [...carried, ...items],
            carriedTurn && turns.every((turn) => turn.id !== liveTurnId)
                ? [carriedTurn, ...turns]
                : turns,
            activeTurnId,
            isFirstTurnCut,
        );
    }, [items, turns, activeTurnId, carried, olderTurns, liveTurnId, isFirstTurnCut]);
    const dayBreaks = useMemo(
        () =>
            agentChatDayBreaks(
                timeline,
                settledChunks.findLast((chunk) => chunk.lastDay !== undefined)?.lastDay,
            ),
        [timeline, settledChunks],
    );
    const allRailMarks = useMemo(
        () =>
            agentChatRailMarks(
                [...settledChunks.flatMap((chunk) => chunk.entries), ...timeline],
                t,
            ),
        [settledChunks, timeline, t],
    );
    const railMarks = useMemo(() => sampleAgentChatRailMarks(allRailMarks), [allRailMarks]);
    return { settledChunks, timeline, dayBreaks, railMarks, allRailMarks };
}
