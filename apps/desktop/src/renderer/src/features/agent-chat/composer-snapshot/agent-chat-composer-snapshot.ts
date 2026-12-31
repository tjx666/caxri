import type {
    AgentChatActivity,
    AgentChatItem,
    AgentChatQueuedMessage,
    AgentChatSnapshot,
} from '@caxri/protocol';
import {
    agentChatActivity,
    currentAgentChatPromptSuggestion,
    unsettledAgentChatPendingMessages,
} from '@caxri/protocol';

import type { Translate } from '../../../i18n';
import { agentChatSendBlock } from '../composer/send/agent-chat-send-tooltip';
import type { AgentChatPendingMessage } from '../transcript/agent-chat-pending';
import { isAgentChatBusy } from '../transcript/agent-chat-presentation';

/**
 * The part of a Chat snapshot the composer reads. `items` keeps only the user's own messages: prompt recall and "Edit
 * from here" (`agentChatRewindTarget`) look at nothing else, and every streamed reply token replaces the snapshot's
 * other items.
 */
type AgentChatComposerSnapshot = Pick<
    AgentChatSnapshot,
    | 'activeTurnId'
    | 'customChoice'
    | 'effort'
    | 'fast'
    | 'goal'
    | 'goalUsage'
    | 'idleCompactionHold'
    | 'model'
    | 'models'
    | 'operation'
    | 'permissionMode'
    | 'plan'
    | 'planMode'
    | 'queue'
    | 'queueLength'
    | 'queuePauseReason'
    | 'tasks'
    | 'turns'
    | 'ultracode'
    | 'usage'
    | 'usageGuard'
> & { items: AgentChatItem[] };

/**
 * Everything the composer derives from the Chat snapshot, as one value. It is built inside the query's `select`, whose
 * result TanStack Query structurally shares: a streamed patch that changes only the reply returns the previous object,
 * so the composer subtree does not render for it.
 */
export interface AgentChatComposerView {
    activeTurnId: string | undefined;
    activity: AgentChatActivity | undefined;
    commands: AgentChatSnapshot['commands'] | undefined;
    /**
     * Whether a message sent to the timeline has not settled into the projection yet.
     */
    hasPendingTimelineMessage: boolean;
    isBusy: boolean;
    isQueuePaused: boolean;
    /**
     * Messages sent to wait in the queue that the projection does not list yet.
     */
    pendingQueue: readonly AgentChatPendingMessage[];
    /**
     * The provider's suggested next message while it follows the latest reply (`currentAgentChatPromptSuggestion`).
     */
    promptSuggestion: string | undefined;
    queue: readonly AgentChatQueuedMessage[] | undefined;
    sendBlock: ReturnType<typeof agentChatSendBlock>;
    snapshot: AgentChatComposerSnapshot | undefined;
}

const NO_PENDING: readonly AgentChatPendingMessage[] = [];

/**
 * What the composer takes from `snapshot`. Pure so it can run in a query `select` and be tested against a stream.
 */
export function selectAgentChatComposerView(
    snapshot: AgentChatSnapshot | undefined,
    context: {
        hasConversation: boolean;
        pendingMessages: readonly AgentChatPendingMessage[];
        processState: Parameters<typeof agentChatSendBlock>[1];
        providerName: string;
        t: Translate;
    },
): AgentChatComposerView {
    const unsettledPending =
        context.pendingMessages.length > 0
            ? unsettledAgentChatPendingMessages(context.pendingMessages, snapshot)
            : NO_PENDING;
    const pendingQueue = unsettledPending.some((message) => message.placement === 'queue')
        ? unsettledPending.filter((message) => message.placement === 'queue')
        : NO_PENDING;
    const hasPendingTimelineMessage = unsettledPending.some(
        (message) => message.placement === 'timeline',
    );
    return {
        activeTurnId: snapshot?.activeTurnId,
        activity: agentChatActivity(
            snapshot,
            context.providerName,
            { hasConversation: context.hasConversation },
            context.t,
        ),
        commands: snapshot?.commands,
        hasPendingTimelineMessage,
        isBusy: isAgentChatBusy(snapshot),
        isQueuePaused: snapshot?.queuePaused ?? false,
        pendingQueue,
        promptSuggestion: currentAgentChatPromptSuggestion(snapshot),
        queue: snapshot?.queue,
        sendBlock: agentChatSendBlock(snapshot, context.processState),
        snapshot: snapshot && {
            activeTurnId: snapshot.activeTurnId,
            customChoice: snapshot.customChoice,
            effort: snapshot.effort,
            fast: snapshot.fast,
            goal: snapshot.goal,
            goalUsage: snapshot.goalUsage,
            idleCompactionHold: snapshot.idleCompactionHold,
            items: snapshot.items.filter((item) => item.type === 'userMessage'),
            model: snapshot.model,
            models: snapshot.models,
            operation: snapshot.operation,
            permissionMode: snapshot.permissionMode,
            plan: snapshot.plan,
            planMode: snapshot.planMode,
            queue: snapshot.queue,
            queueLength: snapshot.queueLength,
            queuePauseReason: snapshot.queuePauseReason,
            tasks: snapshot.tasks,
            turns: snapshot.turns,
            ultracode: snapshot.ultracode,
            usage: snapshot.usage,
            usageGuard: snapshot.usageGuard,
        },
    };
}
