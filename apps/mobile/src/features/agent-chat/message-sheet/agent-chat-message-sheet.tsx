import { useTranslation } from '../../../i18n';
import type { MobileTheme } from '../../../theme/tokens';
import type { ConversationMessageTarget } from '../../conversation/conversation-message-actions';
import { ConversationMessageSheet } from '../../conversation/conversation-message-sheet';
import type { AgentChatEditTarget } from '../agent-chat-message-edit';
import { agentChatMessageEditAvailability } from '../agent-chat-message-edit';
import type { AgentChatController } from '../use-agent-chat';
import { readAgentChatMessageText } from '../use-agent-chat-reply-actions';

/**
 * A long-pressed Chat message's actions. Its whole text comes from Server Core while the Chat is live, so a long
 * message the phone holds only the tail of copies whole and an edit starts from exactly what was sent; a saved copy, or
 * a message that left Core's projection, copies the text the phone holds unless that is only a tail.
 */
export const AgentChatMessageSheet = ({
    canSend,
    chat,
    isConnected,
    message,
    onClose,
    onEditMessage,
    snapshot,
    theme,
}: {
    canSend: boolean;
    chat: AgentChatController;
    isConnected: boolean;
    message: ConversationMessageTarget & { isSelectingFirst?: boolean };
    onClose: () => void;
    onEditMessage: (target: AgentChatEditTarget, text: string) => void;
    /**
     * The window with the older pages the reader loaded, so a message from those pages finds its turn.
     */
    snapshot: AgentChatController['snapshot'];
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const isLive = isConnected && chat.savedAt === undefined;
    const readText = () => readAgentChatMessageText(chat, isConnected, message);
    const availability = isLive
        ? agentChatMessageEditAvailability(snapshot, message.id, t)
        : { canEdit: false as const, reason: t('chat.disabled.send.offline') };
    return (
        <ConversationMessageSheet
            edit={
                canSend && message.role === 'user'
                    ? {
                          availability,
                          onEdit: (text) => {
                              if (availability.canEdit)
                                  onEditMessage(
                                      {
                                          itemId: message.id,
                                          removedTurns: availability.removedTurns,
                                      },
                                      text,
                                  );
                          },
                      }
                    : undefined
            }
            isSelectingFirst={message.isSelectingFirst}
            onClose={onClose}
            readText={readText}
            theme={theme}
        />
    );
};
