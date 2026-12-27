import { useCallback, useEffect, useRef } from 'react';

import type { AgentProviderCatalogEntry } from '@caxri/protocol';

import { LoadingSkeleton } from '../../components/loading-skeleton';
import { useTranslation } from '../../i18n';
import { cn } from '../../lib/utilities';
import { useCaxriQuery } from '../../queries/client';
import { useTerminal } from '../../stores/selectors';
import { dismissReturn } from '../session/session-look-boundary';
import { useTerminalLinkPicker } from '../terminal/hooks/use-terminal-link-picker';
import { TerminalLinkPicker } from '../terminal/terminal-link-picker';
import {
    canSwitchTerminalSurface,
    switchTerminalSurfaceTo,
} from '../terminal/terminal-surface-commands';
import { usePaneViewSession } from '../workbench/pane-view-session';
import { agentChatReadFollowOptions } from './agent-chat-cache-retention';
import { recoverAgentChat } from './agent-chat-commands';
import { AgentChatDock } from './agent-chat-dock';
import { AgentChatEmptyState } from './agent-chat-empty-state';
import type { AgentChatHost } from './agent-chat-host';
import { agentChatHostCapabilities } from './agent-chat-host';
import { AgentChatComposer } from './composer/agent-chat-composer';
import type { AgentChatComposerInput } from './composer/agent-chat-composer-view';
import { useIsAgentChatComposerReady } from './composer-input/device-state/use-is-agent-chat-composer-ready';
import { useAgentChatComposerSnapshot } from './composer-snapshot/use-agent-chat-composer-snapshot';
import { AgentChatFindScope } from './find/agent-chat-find-scope';
import { useAgentChatActivationFocus } from './hooks/use-agent-chat-activation-focus';
import { useAgentChatEditActions } from './hooks/use-agent-chat-edit';
import {
    AgentChatExpansionContext,
    useAgentChatExpansionHost,
} from './hooks/use-agent-chat-expansion';
import type { AgentChatDropHandlers } from './hooks/use-agent-chat-file-input';
import { useAgentChatHistory } from './hooks/use-agent-chat-history';
import { useAgentChatFileLinks } from './hooks/use-agent-chat-open-file';
import { useAgentChatPending } from './hooks/use-agent-chat-pending';
import {
    useAgentChatReturnHint,
    useAgentChatReturnHintSlot,
} from './hooks/use-agent-chat-return-hint';
import { useAgentChatScroll } from './hooks/use-agent-chat-scroll';
import { AgentChatTaskLinksContext, useAgentChatTaskLinks } from './hooks/use-agent-chat-task-link';
import { useAgentChatTimelines } from './hooks/use-agent-chat-timelines';
import {
    AGENT_CHAT_REPLY_NAVIGATION_SHORTCUTS,
    onAgentChatTranscriptKeyDown,
} from './keyboard/agent-chat-reply-navigation';
import { useAgentChatPaneKeys } from './keyboard/use-agent-chat-pane-keys';
import { useAgentChatLoadTiming } from './load-timing/use-agent-chat-load-timing';
import { useLoadingStyle } from './loading';
import { AgentChatSelectionToolbar } from './messages/agent-chat-selection-toolbar';
import { AGENT_CHAT_PANE_ATTRIBUTE } from './permissions/agent-chat-approval-commands';
import { AgentChatMessageRail } from './rail/agent-chat-message-rail';
import {
    AGENT_CHAT_USER_MESSAGE_ATTRIBUTE,
    isAgentChatMessageRailShown,
} from './rail/agent-chat-rail-marks';
import { useAgentChatMessageRail } from './rail/hooks/use-agent-chat-message-rail';
import { AgentChatHistoryHead } from './transcript/agent-chat-history-head';
import {
    agentChatEmptyHint,
    agentChatEmptyMessage,
    agentChatRecoveryNotice,
    isAgentChatTurnLive,
} from './transcript/agent-chat-presentation';
import { AgentChatReturnHint } from './transcript/agent-chat-return-hint';
import { isAgentChatAwaitingReplyInTimeline } from './transcript/agent-chat-timeline';
import {
    AgentChatAwayRecap,
    AgentChatJumpToLatestWithRecap,
} from './transcript/away-recap/agent-chat-away-recap';
import { useAgentChatTailFirstMount } from './transcript/mount/use-agent-chat-tail-first-mount';
import { AgentChatTimelineBody } from './transcript/timeline/agent-chat-timeline-body';
import { AgentChatTurnAnnouncer } from './turns/agent-chat-turn-announcer';
import { useAgentChatVersionView } from './versions/use-agent-chat-versions';
import { markAgentChatOnScreen } from './waiting/agent-chat-on-screen';

/**
 * The rows a sent message rises to the top with: each user message starts a turn, including one still being sent
 * (`data-agent-chat-pending`), so the message rises as it is sent rather than when the provider confirms it.
 */
const AGENT_CHAT_TURN_SELECTOR = `[${AGENT_CHAT_USER_MESSAGE_ATTRIBUTE}], [data-agent-chat-pending]`;

/**
 * The recovery banner's Open as Terminal, offered only when this Terminal can switch surfaces.
 */
function openAsTerminalAction(terminal: ReturnType<typeof useTerminal>): (() => void) | undefined {
    if (!terminal || !canSwitchTerminalSurface(terminal)) return undefined;
    return () => {
        void switchTerminalSurfaceTo(terminal, 'pty');
    };
}

/**
 * Follows a sent message to the bottom. Sending also moves the conversation on from what the user missed, so the return
 * hint about it has done its job.
 */
function sentAction(
    terminal: ReturnType<typeof useTerminal>,
    jumpToLatest: () => void,
    showCurrentVersion: () => void,
): () => void {
    return () => {
        // The conversation continues on the current version, so a message sent while an earlier one is on screen
        // brings the current one back to show where it went.
        showCurrentVersion();
        jumpToLatest();
        if (terminal) dismissReturn(terminal.sessionId);
    };
}

/**
 * The provider catalog capabilities the Chat pane reads.
 */
export type AgentChatPaneCapabilities = Pick<
    AgentProviderCatalogEntry['capabilities'],
    'chatImages' | 'chatRewind' | 'chatRewindFiles'
>;

interface AgentChatPaneProperties {
    ariaLabel: string;
    /**
     * The window mounting the Chat; its `agentChatHostCapabilities` gate "Fork from here" and "Use as Project default".
     */
    host: AgentChatHost;
    /**
     * Whether the Session holding the Chat is on screen. A kept-alive Session behind the visible one stops following
     * its Chat's stream: re-rendering every streamed patch and every paced-text frame of a transcript nobody can see
     * cost as much React work as the visible Chat (measured in `docs/renderer-performance.md`). The cache stays current
     * through `agentChat.patch`, so showing the Session again renders the latest snapshot once.
     */
    isSessionVisible: boolean;
    /**
     * Whether the Chat is on screen in the active pane, so mounting it is the user activating it.
     */
    isShown: boolean;
    /**
     * The provider catalog's display name, for copy that names the Agent.
     */
    providerName: string;
    /**
     * The provider catalog's capabilities: `chatImages` for image attachments, `chatRewind` for "Edit from here" and
     * "Fork from here", and `chatRewindFiles` for reverting files with an edit.
     */
    capabilities: AgentChatPaneCapabilities;
    terminalId: string;
}

/**
 * The structured surface of a Chat Terminal (ADR 0012): the conversation Server Core projects from the provider's own
 * protocol, rendered in place of a terminal grid. The projection lives in the shared query cache and is kept current by
 * `agentChat.patch` (see `agent-chat-client.ts`), so this view only reads it. Mounted per Terminal (keyed by its id),
 * so scroll-follow state never carries from one Chat to another.
 */
export function AgentChatPane(properties: AgentChatPaneProperties) {
    // Renders nothing for the moment a reloaded window reads its stored images (see the hook).
    return useIsAgentChatComposerReady(properties.terminalId) ? (
        <AgentChatPaneContent {...properties} />
    ) : null;
}

function AgentChatPaneContent({
    ariaLabel,
    host,
    isSessionVisible,
    isShown,
    providerName,
    capabilities,
    terminalId,
}: AgentChatPaneProperties) {
    const { t } = useTranslation();
    const query = useCaxriQuery(
        'agentChat.read',
        { terminalId },
        { staleTime: Infinity, ...agentChatReadFollowOptions(isSessionVisible) },
    );
    const snapshot = query.data;
    const projectRoot = usePaneViewSession()?.rootPath;
    const inputReference = useRef<AgentChatComposerInput | null>(null);
    const composerDrop = useRef<AgentChatDropHandlers | null>(null);
    const { canFork, canOpenBesideChat, canOpenContext, canSaveProjectDefault } =
        agentChatHostCapabilities(host);
    const { composerEdit, editActions, setEditingId } = useAgentChatEditActions(
        terminalId,
        snapshot,
        { canFork, providerName, capabilities },
    );
    const pending = useAgentChatPending(terminalId, snapshot);
    const versionView = useAgentChatVersionView(terminalId, pending.timelineSnapshot, editActions);
    // The waiting popup leaves out a Chat on screen here, whose own request card already asks.
    useEffect(
        () => (isSessionVisible ? markAgentChatOnScreen(terminalId) : undefined),
        [isSessionVisible, terminalId],
    );
    const scroll = useAgentChatScroll(snapshot?.revision, {
        isTurnLive: isAgentChatTurnLive(snapshot, pending.timeline.length > 0),
        latestPromptId: snapshot?.items.findLast((item) => item.type === 'userMessage')?.id,
        traceLabel: terminalId.slice(0, 8),
        turnSelector: AGENT_CHAT_TURN_SELECTOR,
    });
    const {
        scrollReference,
        contentReference,
        spacerReference,
        isLatestInView,
        onScroll,
        jumpToLatest,
        stopFollowing,
        anchor,
    } = scroll;
    const expansion = useAgentChatExpansionHost(anchor);
    const focusComposer = useCallback(() => inputReference.current?.focus(), []);
    /**
     * A cited file resolves exactly like a path printed in a Terminal: against the Projects this Chat Terminal may
     * reach, with the same candidate picker when several match.
     */
    const linkPicker = useTerminalLinkPicker(terminalId, focusComposer);
    const { statusShimmer } = useLoadingStyle();
    const onKeyDown = useAgentChatPaneKeys(terminalId, snapshot, inputReference, scroll);
    useAgentChatActivationFocus(inputReference, { isShown, terminalId });
    const history = useAgentChatHistory(terminalId, snapshot, {
        scrollReference,
        contentReference,
        stopFollowing,
    });
    const olderItems = history.history.items;
    const fileLinks = useAgentChatFileLinks(terminalId, [olderItems, snapshot?.items ?? []]);
    const { settledChunks, timeline, dayBreaks, railMarks } = useAgentChatTimelines(
        versionView.snapshot,
        history.history,
    );
    const { start: mountedFrom, mountAll } = useAgentChatTailFirstMount(timeline.length);
    const rail = useAgentChatMessageRail(
        scrollReference,
        contentReference,
        railMarks,
        stopFollowing,
        mountAll,
    );
    const taskLinks = useAgentChatTaskLinks(snapshot?.tasks, terminalId, canOpenBesideChat);
    /**
     * Read from the Terminal record like the PTY pane does: a hand-over to another client is recorded there as
     * `detached`, while the projection only reads `stopped`.
     */
    const terminal = useTerminal(terminalId);
    const returnHint = useAgentChatReturnHint(terminal?.sessionId, snapshot, olderItems, {
        scrollReference,
        contentReference,
        isLatestInView,
    });
    const { slotReference: returnHintSlotReference, onScroll: onTranscriptScroll } =
        useAgentChatReturnHintSlot(contentReference, onScroll, {
            isShown: Boolean(terminal && returnHint),
        });
    const processState = terminal?.lastProcessState;
    const { isLoading: isConversationLoading } = useAgentChatLoadTiming({
        snapshot,
        terminal,
        isPending: query.isPending,
        isError: query.isError,
        isSessionVisible,
    });
    const composerView = useAgentChatComposerSnapshot(terminalId, {
        hasConversation: Boolean(terminal?.agentSessionId),
        isSessionVisible,
        processState,
        providerName,
    });
    const openAsTerminal = openAsTerminalAction(terminal);
    const emptyMessage = agentChatEmptyMessage(snapshot, processState, providerName, t);
    const emptyHint = processState !== 'detached' && agentChatEmptyHint(capabilities.chatImages, t);
    const freshChatTerminal = pending.timeline.length > 0 ? undefined : terminal;
    const recoveryNotice = agentChatRecoveryNotice(
        snapshot,
        { isLoadError: query.isError, processState },
        providerName,
        t,
    );
    const recover = (): void => {
        /**
         * The banner, and the button that was just clicked, unmount once the Chat restarts. Handing focus to the
         * composer keeps a draft written while the Chat could not send one key away instead of dropping focus on the
         * document body.
         */
        focusComposer();
        recoverAgentChat(terminalId, recoveryNotice, query.refetch);
    };
    return (
        <section
            {...{ [AGENT_CHAT_PANE_ATTRIBUTE]: '' }}
            aria-label={ariaLabel}
            // `relative` anchors the composer's whole-Chat drop tint (see `AgentChatComposer`).
            className="relative flex h-full min-h-0 flex-col bg-background"
            // Picks the status line and running work rows' sweep (`activity-shimmer` in styles.css).
            data-agent-chat-status-shimmer={statusShimmer}
            onKeyDown={onKeyDown}
            onDragLeave={(event) => composerDrop.current?.onDragLeave(event)}
            onDragOver={(event) => composerDrop.current?.onDragOver(event)}
            onDrop={(event) => composerDrop.current?.onDrop(event)}
        >
            <div className="relative min-h-0 flex-1">
                <AgentChatFindScope
                    agentSessionId={terminal?.agentSessionId}
                    contentReference={contentReference}
                    focusComposer={focusComposer}
                    hasUnsearchedHistory={history.hasEarlier}
                    earlierStatus={history.history.status}
                    loadEarlier={history.hasMore ? history.loadOlder : undefined}
                    onOpen={mountAll}
                    scrollReference={scrollReference}
                    stopFollowing={stopFollowing}
                    terminalId={terminalId}
                >
                    {/* A named log, so screen readers can find the transcript, and focusable so the keyboard can scroll
                        it without a pointer. `aria-live` is off because a log is polite by default, which would read
                        every streamed token aloud; `AgentChatTurnAnnouncer` owns what is announced. */}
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
                        onScroll={onTranscriptScroll}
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
                                onReply={focusComposer}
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
                    <AgentChatPaneOverlays
                        contentReference={contentReference}
                        inputReference={inputReference}
                        isLatestInView={isLatestInView}
                        rail={rail}
                        railMarks={railMarks}
                        returnHint={returnHint}
                        scrollReference={scrollReference}
                        snapshot={snapshot}
                        terminal={terminal}
                        terminalId={terminalId}
                        onFocusComposer={focusComposer}
                        onJumpToLatest={jumpToLatest}
                    />
                </AgentChatFindScope>
            </div>
            <AgentChatDock
                answeredRequestIds={pending.answeredRequestIds}
                projectRoot={projectRoot}
                providerName={providerName}
                recoveryNotice={recoveryNotice}
                snapshot={snapshot}
                terminalId={terminalId}
                onAnswered={focusComposer}
                onOpenAsTerminal={openAsTerminal}
                onRecover={recover}
            />
            <AgentChatTurnAnnouncer activeTurnId={snapshot?.activeTurnId} turns={snapshot?.turns} />
            <TerminalLinkPicker
                isOpen={linkPicker.isOpen}
                isTruncated={linkPicker.isTruncated}
                links={linkPicker.links}
                mode={linkPicker.mode}
                status={linkPicker.status}
                onOpenChange={linkPicker.onOpenChange}
                onSelect={linkPicker.selectLink}
            />
            <AgentChatComposer
                activeTurnId={composerView.activeTurnId}
                activity={composerView.activity}
                canOpenContext={canOpenContext}
                canSaveProjectDefault={canSaveProjectDefault}
                sendBlock={composerView.sendBlock}
                commands={composerView.commands}
                dropHandlersReference={composerDrop}
                edit={{
                    handleReference: composerEdit,
                    filesUnsupportedReason: capabilities.chatRewindFiles
                        ? undefined
                        : t('agentChat.pane.filesUnsupported', { provider: providerName }),
                    onEditingChange: setEditingId,
                }}
                inputReference={inputReference}
                isBusy={composerView.isBusy}
                isQueuePaused={composerView.isQueuePaused}
                isShown={isShown}
                providerName={providerName}
                onOpenTask={taskLinks.openTask}
                onSent={sentAction(terminal, jumpToLatest, versionView.showCurrent)}
                pendingQueue={composerView.pendingQueue}
                promptSuggestion={composerView.promptSuggestion}
                queue={composerView.queue}
                snapshot={composerView.snapshot}
                supportsImages={capabilities.chatImages}
                terminalId={terminalId}
            />
        </section>
    );
}

function AgentChatPaneOverlays({
    contentReference,
    inputReference,
    isLatestInView,
    rail,
    railMarks,
    returnHint,
    scrollReference,
    snapshot,
    terminal,
    terminalId,
    onFocusComposer,
    onJumpToLatest,
}: {
    contentReference: Parameters<typeof AgentChatSelectionToolbar>[0]['contentReference'];
    inputReference: Parameters<typeof AgentChatJumpToLatestWithRecap>[0]['focusTarget'];
    isLatestInView: boolean;
    rail: ReturnType<typeof useAgentChatMessageRail>;
    railMarks: Parameters<typeof AgentChatMessageRail>[0]['marks'];
    returnHint: ReturnType<typeof useAgentChatReturnHint>;
    scrollReference: Parameters<typeof AgentChatSelectionToolbar>[0]['scrollReference'];
    snapshot: Parameters<typeof AgentChatJumpToLatestWithRecap>[0]['snapshot'];
    terminal: ReturnType<typeof useTerminal>;
    terminalId: string;
    onFocusComposer: () => void;
    onJumpToLatest: () => void;
}) {
    return (
        <>
            <AgentChatReturnHint
                hint={terminal ? returnHint : undefined}
                onDismiss={() => {
                    if (terminal) dismissReturn(terminal.sessionId);
                }}
                onJump={rail.jumpToTurn}
            />
            <AgentChatSelectionToolbar
                contentReference={contentReference}
                scrollReference={scrollReference}
                terminalId={terminalId}
                onQuoted={onFocusComposer}
            />
            <AgentChatMessageRail
                activeIndex={rail.activeIndex}
                marks={railMarks}
                onJump={rail.jumpTo}
            />
            <AgentChatJumpToLatestWithRecap
                focusTarget={inputReference}
                isLatestInView={isLatestInView}
                snapshot={snapshot}
                terminalId={terminalId}
                onJump={onJumpToLatest}
            />
        </>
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
