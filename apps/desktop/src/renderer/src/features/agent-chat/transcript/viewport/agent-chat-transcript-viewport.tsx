import type { ComponentProps } from 'react';

import { LoadingSkeleton } from '../../../../components/loading-skeleton';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../lib/utilities';
import { AgentChatEmptyState } from '../../agent-chat-empty-state';
import type { useAgentChatExpansionHost } from '../../hooks/use-agent-chat-expansion';
import { AgentChatExpansionContext } from '../../hooks/use-agent-chat-expansion';
import type { useAgentChatHistory } from '../../hooks/use-agent-chat-history';
import type { useAgentChatFileLinks } from '../../hooks/use-agent-chat-open-file';
import type { useAgentChatPending } from '../../hooks/use-agent-chat-pending';
import type { useAgentChatReturnHintSlot } from '../../hooks/use-agent-chat-return-hint';
import type { useAgentChatScroll } from '../../hooks/use-agent-chat-scroll';
import type { useAgentChatTaskLinks } from '../../hooks/use-agent-chat-task-link';
import { AgentChatTaskLinksContext } from '../../hooks/use-agent-chat-task-link';
import type { useAgentChatTimelines } from '../../hooks/use-agent-chat-timelines';
import {
    AGENT_CHAT_REPLY_NAVIGATION_SHORTCUTS,
    onAgentChatTranscriptKeyDown,
} from '../../keyboard/agent-chat-reply-navigation';
import type { AgentChatMessageRail } from '../../rail/agent-chat-message-rail';
import { isAgentChatMessageRailShown } from '../../rail/agent-chat-rail-marks';
import type { useAgentChatVersionView } from '../../versions/use-agent-chat-versions';
import { AgentChatHistoryHead } from '../agent-chat-history-head';
import { isAgentChatAwaitingReplyInTimeline } from '../agent-chat-timeline';
import type { AgentChatJumpToLatestWithRecap } from '../away-recap/agent-chat-away-recap';
import { AgentChatAwayRecap } from '../away-recap/agent-chat-away-recap';
import { AgentChatTimelineBody } from '../timeline/agent-chat-timeline-body';

interface AgentChatTranscriptViewportProperties {
    canFork: boolean;
    contentReference: ReturnType<typeof useAgentChatScroll>['contentReference'];
    dayBreaks: ReturnType<typeof useAgentChatTimelines>['dayBreaks'];
    emptyHint: ComponentProps<typeof AgentChatEmptyState>['hint'];
    emptyMessage: ComponentProps<typeof AgentChatEmptyState>['message'];
    expansion: ReturnType<typeof useAgentChatExpansionHost>;
    fileLinks: ReturnType<typeof useAgentChatFileLinks>;
    freshChatTerminal: ComponentProps<typeof AgentChatEmptyState>['freshChatTerminal'];
    history: ReturnType<typeof useAgentChatHistory>;
    isConversationLoading: boolean;
    isSessionVisible: boolean;
    mountedFrom: number;
    openAsTerminal?: () => void;
    pending: ReturnType<typeof useAgentChatPending>;
    providerName: string;
    railMarks: ComponentProps<typeof AgentChatMessageRail>['marks'];
    returnHintSlotReference: ReturnType<typeof useAgentChatReturnHintSlot>['slotReference'];
    scrollReference: ReturnType<typeof useAgentChatScroll>['scrollReference'];
    settledChunks: ReturnType<typeof useAgentChatTimelines>['settledChunks'];
    snapshot: ComponentProps<typeof AgentChatJumpToLatestWithRecap>['snapshot'];
    spacerReference: ReturnType<typeof useAgentChatScroll>['spacerReference'];
    taskLinks: ReturnType<typeof useAgentChatTaskLinks>;
    terminalId: string;
    timeline: ReturnType<typeof useAgentChatTimelines>['timeline'];
    versionView: ReturnType<typeof useAgentChatVersionView>;
    onFocusComposer: () => void;
    onScroll: ReturnType<typeof useAgentChatReturnHintSlot>['onScroll'];
}

/**
 * Scrollable Agent Chat transcript container hosting history pagination, loading skeleton, timeline body, away recap,
 * empty state, and the scroll-spacer/return-hint slots.
 */
export function AgentChatTranscriptViewport({
    canFork,
    contentReference,
    dayBreaks,
    emptyHint,
    emptyMessage,
    expansion,
    fileLinks,
    freshChatTerminal,
    history,
    isConversationLoading,
    isSessionVisible,
    mountedFrom,
    openAsTerminal,
    pending,
    providerName,
    railMarks,
    returnHintSlotReference,
    scrollReference,
    settledChunks,
    snapshot,
    spacerReference,
    taskLinks,
    terminalId,
    timeline,
    versionView,
    onFocusComposer,
    onScroll,
}: AgentChatTranscriptViewportProperties) {
    const { t } = useTranslation();
    const olderItems = history.history.items;
    return (
        // A named log, so screen readers can find the transcript, and focusable so the keyboard can scroll it without
        // a pointer. `aria-live` is off because a log is polite by default, which would read every streamed token
        // aloud; `AgentChatTurnAnnouncer` owns what is announced.
        <div
            aria-keyshortcuts={AGENT_CHAT_REPLY_NAVIGATION_SHORTCUTS}
            aria-label={t('agentChat.timeline.transcriptLabel')}
            aria-live="off"
            // The transcript runs on under Jump to latest (DESIGN.md "Scroll edge cues").
            className="absolute inset-0 overflow-y-auto outline-none focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent"
            ref={scrollReference}
            role="log"
            tabIndex={0}
            onKeyDown={onAgentChatTranscriptKeyDown}
            onScroll={onScroll}
        >
            <div
                className={cn(
                    'mx-auto flex max-w-3xl flex-col gap-3 px-4 py-4 select-none',
                    // Clear the rail on both sides, by what the centering margin lacks (DESIGN.md "Spacing and radius").
                    isAgentChatMessageRailShown(railMarks) &&
                        'px-[clamp(1rem,calc(2rem_-_(100%_-_48rem)_/_2),2rem)]',
                )}
                ref={contentReference}
            >
                <AgentChatHistoryHead
                    hasFailed={history.history.status === 'failed'}
                    hasMore={history.hasMore}
                    isAutoLoadEnabled={mountedFrom === 0 && isSessionVisible}
                    isLoading={history.history.status === 'loading'}
                    isUnavailable={history.history.truncated}
                    loadedCount={olderItems.length}
                    providerName={providerName}
                    scrollReference={scrollReference}
                    onLoad={history.loadOlder}
                    onOpenAsTerminal={openAsTerminal}
                />
                {isConversationLoading && <ConversationLoading />}
                <AgentChatExpansionContext value={expansion}>
                    <AgentChatTaskLinksContext value={taskLinks}>
                        <AgentChatTimelineBody
                            dayBreaks={dayBreaks}
                            isAwaitingReply={
                                pending.timeline.length === 0 &&
                                isAgentChatAwaitingReplyInTimeline(snapshot, timeline)
                            }
                            isHistoryComplete={!history.hasEarlier}
                            mcpServers={snapshot?.mcpServers}
                            mountedFrom={mountedFrom}
                            pending={pending}
                            canFork={canFork}
                            settledChunks={settledChunks}
                            terminalId={terminalId}
                            timeline={timeline}
                            versionView={versionView}
                            fileLinks={fileLinks}
                        />
                    </AgentChatTaskLinksContext>
                </AgentChatExpansionContext>
                <AgentChatAwayRecap
                    snapshot={snapshot}
                    terminalId={terminalId}
                    onReply={onFocusComposer}
                />
                <AgentChatEmptyState
                    freshChatTerminal={freshChatTerminal}
                    hint={emptyHint}
                    message={emptyMessage}
                />
            </div>
            <div aria-hidden data-agent-chat-turn-space ref={spacerReference} />
            {/* Keeps the return hint, shown only at the latest entry, off the last line. */}
            <div aria-hidden className="h-0" ref={returnHintSlotReference} />
        </div>
    );
}

/**
 * Placeholder turns while the conversation is read. They are drawn at once rather than after the usual skeleton delay:
 * the header and composer are already on screen, so a blank transcript reads as an empty conversation, not a wait.
 */
function ConversationLoading() {
    const { t } = useTranslation();
    return (
        <LoadingSkeleton
            isImmediate
            label={t('agentChat.timeline.loadingConversation')}
            variant="transcript"
        />
    );
}
