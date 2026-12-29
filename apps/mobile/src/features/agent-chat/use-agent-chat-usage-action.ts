import { useCallback, useSyncExternalStore } from 'react';

import { showToast } from '../../components/toast-store';
import { useTranslation } from '../../i18n';
import { notifyListeners } from '../../lib/notify-listeners';
import { useMobileClient } from '../connection/mobile-client-provider';
import type { AgentChatUsageAction } from './agent-chat-usage-actions';
import { AGENT_CHAT_USAGE_ACTION_FAILURES } from './agent-chat-usage-actions';

// Shared per-Chat pending state so the guard card and timeline notice never submit competing usage actions.
const pendingByTerminal = new Map<string, AgentChatUsageAction>();
const listeners = new Set<() => void>();

const emitPending = (): void => {
    notifyListeners(listeners, undefined);
};

const subscribePending = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

/**
 * Runs a usage card's action on one Chat, one at a time across both the guard card and timeline notice: `pending` names
 * the action on its way, so its button shows a spinner and the other buttons wait. The result arrives on the Chat's
 * snapshot (the wait ends, the hand-off document lands, the guard lifts, the model switches); a refusal is a toast in
 * Desktop's words, and a completed direct model switch confirms the new model.
 */
export const useAgentChatUsageAction = (terminalId: string) => {
    const { request } = useMobileClient();
    const { t } = useTranslation();
    const pending = useSyncExternalStore(subscribePending, () => pendingByTerminal.get(terminalId));
    const run = useCallback(
        async (
            action: AgentChatUsageAction,
            turnId?: string,
            model?: string,
            modelLabel?: string,
        ): Promise<void> => {
            if (pendingByTerminal.has(terminalId)) return;
            pendingByTerminal.set(terminalId, action);
            emitPending();
            try {
                switch (action) {
                    case 'cancel':
                    case 'continueNow': {
                        if (!turnId) return;
                        await request('mobile.agentChat.usageLimitWait', {
                            terminalId,
                            turnId,
                            action,
                        });
                        break;
                    }
                    case 'continueWithModel': {
                        if (!turnId || !model) return;
                        await request('mobile.agentChat.continueWithModel', {
                            terminalId,
                            model,
                            turnId,
                        });
                        showToast(
                            'success',
                            t('chat.usageLimit.switchedTo', { model: modelLabel ?? model }),
                        );
                        break;
                    }
                    case 'compactAndSwitch': {
                        if (!model) return;
                        // Compaction runs asynchronously on Server Core and reports progress through snapshot.modelSwitch.
                        await request('mobile.agentChat.continueWithModel', {
                            terminalId,
                            model,
                            compact: true,
                        });
                        break;
                    }
                    case 'switchModel': {
                        if (!model) return;
                        await request('mobile.agentChat.continueWithModel', { terminalId, model });
                        showToast(
                            'success',
                            t('chat.usageLimit.switchedTo', { model: modelLabel ?? model }),
                        );
                        break;
                    }
                    case 'generateHandoff': {
                        await request('mobile.agentChat.generateHandoff', { terminalId });
                        break;
                    }
                    case 'allowChatUsageGuard': {
                        await request('mobile.agentChat.bypassUsageGuard', {
                            terminalId,
                            scope: 'chat',
                        });
                        break;
                    }
                    case 'bypassUsageGuard': {
                        await request('mobile.agentChat.bypassUsageGuard', {
                            terminalId,
                            scope: 'all',
                        });
                        break;
                    }
                }
            } catch {
                showToast('error', t(AGENT_CHAT_USAGE_ACTION_FAILURES[action]));
            } finally {
                pendingByTerminal.delete(terminalId);
                emitPending();
            }
        },
        [request, t, terminalId],
    );
    return { pending, run };
};
