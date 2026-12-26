import { memo } from 'react';

import type { MobileTheme } from '../../theme/tokens';
import { useConversationDisclosure } from '../conversation/conversation-disclosure';
import { ConversationEntry } from '../conversation/conversation-entry';
import { AgentChatAnsweredQuestions } from './agent-chat-answered-questions';
import { AgentChatAwayRecap } from './agent-chat-away-recap';
import { AgentChatDelegatedMessage } from './agent-chat-delegated-message';
import { AgentChatDelegationNoticeRows } from './agent-chat-delegation-notice-rows';
import { AgentChatFeedback } from './agent-chat-feedback';
import { AgentChatHandoffTarget } from './agent-chat-handoff-target';
import { AgentChatPathChips } from './agent-chat-path-chips';
import { AgentChatPendingMessage } from './agent-chat-pending-message';
import { AgentChatReplyActionBar } from './agent-chat-reply-action-bar';
import { AgentChatReplyPlaceholder } from './agent-chat-reply-placeholder';
import { AgentChatSteeredMark } from './agent-chat-steered-mark';
import type { AgentChatTimelineEntry as Entry } from './agent-chat-timeline';
import { AgentChatTurnFold } from './agent-chat-turn-fold';
import { AgentChatWorkGroup } from './agent-chat-work-group';
import { AgentChatTurnArtifacts } from './artifacts/agent-chat-turn-artifacts';
import { ClippedMessageNotice } from './message-hydration/clipped-message-notice';
import type { AgentChatClippedNoticeState } from './message-hydration/message-hydration-model';

/**
 * A message row through the shared Conversation renderer, with what only Chat adds around the bubble: the files it
 * cites, the steered mark, and a hand-off's target.
 */
const AgentChatMessageEntry = ({
    clippedNotice,
    entry,
    onRetryClippedMessage,
    theme,
}: {
    clippedNotice?: AgentChatClippedNoticeState;
    entry: Extract<Entry, { kind: 'message' }>;
    onRetryClippedMessage?: (itemId: string) => void;
    theme: MobileTheme;
}) => (
    <>
        {clippedNotice ? (
            <ClippedMessageNotice
                align={entry.message.type === 'userMessage' ? 'right' : 'left'}
                id={entry.id}
                notice={clippedNotice}
                onRetry={() => onRetryClippedMessage?.(entry.id)}
                theme={theme}
            />
        ) : null}
        <ConversationEntry
            entry={entry.message}
            handoff={
                entry.handoff
                    ? {
                          footer: (
                              <AgentChatHandoffTarget sentAt={entry.handoff.sentAt} theme={theme} />
                          ),
                          note: entry.handoff.note,
                      }
                    : undefined
            }
            theme={theme}
            userLeading={entry.isSteered ? <AgentChatSteeredMark theme={theme} /> : undefined}
            userExtras={
                entry.cited ? (
                    <AgentChatPathChips
                        references={entry.cited.references}
                        skills={entry.cited.skills}
                        theme={theme}
                    />
                ) : undefined
            }
        />
    </>
);

/**
 * One row of the phone's Chat timeline. Messages draw through the shared Conversation renderer, so a Chat's replies,
 * bubbles, and notices look like a terminal Agent's; work, a turn's artifacts, and its `Worked for` fold row are the
 * Chat's own, and so is a message still on its way. Memoized so a streamed patch redraws only the rows whose entry
 * changed (`stabilizeAgentChatEntries` keeps the others the same objects).
 */
export const AgentChatTimelineEntry = memo(
    ({
        clippedNotice,
        entry,
        onDismissRecap,
        onRetryClippedMessage,
        onToggle,
        provider,
        terminalId,
        theme,
    }: {
        /**
         * Status line above a message whose head was clipped for the mobile frame until its full text finishes loading.
         */
        clippedNotice?: AgentChatClippedNoticeState;
        entry: Entry;
        /**
         * Closes the away recap (by its `generatedAt`).
         */
        onDismissRecap: (generatedAt: number) => void;
        /**
         * Retries loading the full text of a clipped message after a transient read failure.
         */
        onRetryClippedMessage?: (itemId: string) => void;
        /**
         * Folds or unfolds a turn (by turn id), a delegated task's pointer, or an answered question list (by entry id).
         */
        onToggle: (id: string) => void;
        /**
         * The Agent's name, for a usage-limit notice's headline.
         */
        provider: string;
        terminalId?: string;
        theme: MobileTheme;
    }) => {
        const disclose = useConversationDisclosure();
        const toggle = (id: string): void => {
            disclose();
            onToggle(id);
        };
        switch (entry.kind) {
            case 'feedback': {
                return <AgentChatFeedback item={entry.notice} provider={provider} theme={theme} />;
            }
            case 'message': {
                return (
                    <AgentChatMessageEntry
                        clippedNotice={clippedNotice}
                        entry={entry}
                        onRetryClippedMessage={onRetryClippedMessage}
                        theme={theme}
                    />
                );
            }
            case 'answered': {
                return <AgentChatAnsweredQuestions entry={entry} onToggle={toggle} theme={theme} />;
            }
            case 'delegated': {
                return (
                    <AgentChatDelegatedMessage
                        body={entry.body}
                        id={entry.id}
                        isExpanded={entry.isExpanded}
                        onToggle={toggle}
                        task={entry.task}
                        text={entry.text}
                        theme={theme}
                    />
                );
            }
            case 'delegationNotice': {
                return (
                    <AgentChatDelegationNoticeRows
                        id={entry.id}
                        notice={entry.notice}
                        theme={theme}
                    />
                );
            }
            case 'work': {
                return (
                    <AgentChatWorkGroup
                        id={entry.id}
                        isOpen={entry.isOpen}
                        isSteerReply={entry.isSteerReply}
                        rows={entry.rows}
                        summarized={entry.summarized}
                        theme={theme}
                    />
                );
            }
            case 'artifacts': {
                return (
                    <AgentChatTurnArtifacts
                        artifacts={entry.artifacts}
                        terminalId={terminalId}
                        theme={theme}
                    />
                );
            }
            case 'replyActions': {
                return (
                    <AgentChatReplyActionBar
                        replyId={entry.replyId}
                        sentAt={entry.sentAt}
                        sources={entry.sources}
                        theme={theme}
                        turnId={entry.turnId}
                    />
                );
            }
            case 'pending': {
                return (
                    <AgentChatPendingMessage
                        id={entry.id}
                        imageUris={entry.imageUris}
                        text={entry.text}
                        theme={theme}
                        wait={entry.wait}
                    />
                );
            }
            case 'awayRecap': {
                return (
                    <AgentChatAwayRecap
                        generatedAt={entry.generatedAt}
                        onDismiss={() => onDismissRecap(entry.generatedAt)}
                        text={entry.text}
                        theme={theme}
                    />
                );
            }
            case 'awaiting': {
                return <AgentChatReplyPlaceholder theme={theme} />;
            }
            case 'turn': {
                return <AgentChatTurnFold entry={entry} onToggle={toggle} theme={theme} />;
            }
        }
    },
);
