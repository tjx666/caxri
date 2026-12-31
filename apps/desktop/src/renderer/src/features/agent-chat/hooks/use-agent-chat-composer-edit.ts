import type { RefObject } from 'react';
import { useEffect, useImperativeHandle, useRef, useState } from 'react';

import type { AgentChatImageInput, AgentChatSnapshot } from '@caxri/protocol';
import { parseAgentChatPathReferences } from '@caxri/protocol';

import { useTranslation } from '../../../i18n';
import { pushToast } from '../../../stores/toasts';
import { cachedAgentChatSnapshot, readAgentChatMessageImages } from '../agent-chat-client';
import { cachedAgentChatMessageImages } from '../attachments/agent-chat-sent-image-originals';
import type { AgentChatComposerInput } from '../composer/agent-chat-composer-view';
import type { AgentChatEdit } from '../composer/agent-chat-edit';
import {
    agentChatEditAvailability,
    agentChatEditRemovedTurns,
    agentChatEditSendAction,
    agentChatRestoredImageAttachments,
    agentChatStoppedTurnEditTarget,
    readAgentChatEdit,
    writeAgentChatEdit,
} from '../composer/agent-chat-edit';
import type { AgentChatEditBarProperties as AgentChatEditBarProperties } from '../composer/agent-chat-edit-bar';
import type { AgentChatAttachment } from '../composer-input/agent-chat-drafts';
import {
    agentChatReferenceAttachments,
    draftAfterEditCancel,
    readAgentChatAttachments,
    readAgentChatDraft,
} from '../composer-input/agent-chat-drafts';
import { agentChatEscapeAction, agentChatSendAction } from '../transcript/agent-chat-presentation';
import type { useAgentChatAttachments } from './use-agent-chat-attachments';
import type { useAgentChatSubmit } from './use-agent-chat-submit';

export interface AgentChatComposerEditHandle {
    startEdit: (itemId: string, text: string) => void;
}

/**
 * What the Chat pane gives the composer for "Edit from here".
 */
export interface AgentChatComposerEditOptions {
    /**
     * Whether this provider supports rewinding the conversation (`capabilities.chatRewind`).
     */
    canRewind: boolean;
    /**
     * Receives `startEdit`, which a message's "Edit from here" calls.
     */
    handleReference: RefObject<AgentChatComposerEditHandle | null>;
    /**
     * Why "Edit from here" cannot revert files with this provider (`capabilities.chatRewindFiles`), or `undefined`.
     */
    filesUnsupportedReason: string | undefined;
    /**
     * Reports the message being edited, so the timeline can mark it.
     */
    onEditingChange: (itemId: string | undefined) => void;
}

/**
 * The composer's "Edit from here" state: which earlier message is being edited, how many turns sending replaces, and
 * the draft Cancel puts back. The edit survives switching Sessions (`agent-chat-edit`), and ends by itself once the
 * Chat no longer holds its message (it was reset, or restarted onto other history).
 */
export function useAgentChatComposerEdit({
    attachments,
    canSend,
    draft,
    focusInput,
    inputReference,
    isBusy,
    isQueuedCommand = false,
    isTurnRunning,
    options,
    providerName,
    snapshot,
    submitEdit,
    supportsImages,
    terminalId,
    setDraft,
}: {
    /**
     * Swaps in the edited message's file, folder, skill, and image attachments, and restores previous attachments on
     * Cancel or after sending.
     */
    attachments: Pick<ReturnType<typeof useAgentChatAttachments>, 'replaceAll' | 'restoreUnsent'>;
    canSend: boolean;
    draft: string;
    focusInput: () => void;
    inputReference: RefObject<AgentChatComposerInput | null>;
    isBusy: boolean;
    /**
     * Whether the current draft is a non-steerable provider control command that queues behind a running turn.
     */
    isQueuedCommand?: boolean;
    isTurnRunning: boolean;
    options: AgentChatComposerEditOptions;
    providerName: string;
    snapshot:
        | (Pick<AgentChatSnapshot, 'activeTurnId' | 'goal' | 'items' | 'planMode' | 'turns'> &
              Partial<Pick<AgentChatSnapshot, 'operation' | 'queue' | 'queueLength'>>)
        | undefined;
    submitEdit: ReturnType<typeof useAgentChatSubmit>['submitEdit'];
    supportsImages: boolean;
    terminalId: string;
    setDraft: (update: (current: string) => string) => void;
}) {
    const { t } = useTranslation();
    const [edit, setEditState] = useState(() => readAgentChatEdit(terminalId));
    const setEdit = (next: AgentChatEdit | undefined): void => {
        writeAgentChatEdit(terminalId, next);
        setEditState(next);
        options.onEditingChange(next?.itemId);
    };
    /**
     * The edit as stored now. A turn review comment added to the Chat during the edit extends the stored edit's
     * `appendedDraft` (`appendToAgentChatDraft`) without re-rendering this composer, so Cancel and every rewrite of the
     * edit start from the stored one rather than from this hook's state.
     */
    const storedEdit = (current: AgentChatEdit): AgentChatEdit =>
        readAgentChatEdit(terminalId) ?? current;
    const removedTurns = edit && snapshot ? agentChatEditRemovedTurns(snapshot, edit) : undefined;
    const active = edit && removedTurns !== undefined ? { ...edit, removedTurns } : undefined;
    /**
     * Attachments held in the composer before the edit started, put back on Cancel or after sending. Kept for this
     * mount only: an edit restored after a reload clears its own attachments on Cancel.
     */
    const previousAttachments = useRef<AgentChatAttachment[]>([]);
    /**
     * Monotonic token cancelling any in-flight `agentChat.readImage` backfill when another edit starts, cancels, sends,
     * or the composer unmounts.
     */
    const loadRequestId = useRef(0);
    const isLoadingImages = useRef(false);
    /**
     * The user-stopped turn whose Up-after-Stop edit the user cancelled with Escape or Cancel, so pressing ArrowUp
     * again in the empty composer falls back to prompt history instead of trapping the user in the edit.
     */
    const dismissedStoppedTurnId = useRef<string | undefined>(undefined);
    useEffect(
        () => () => {
            loadRequestId.current += 1;
            isLoadingImages.current = false;
        },
        [],
    );
    const applyEditStart = (
        itemId: string,
        message: string,
        restoredImages: readonly AgentChatImageInput[],
        previousDraft: string,
    ): void => {
        const { text, ...cited } = parseAgentChatPathReferences(message);
        const editAttachments: AgentChatAttachment[] = [
            ...agentChatReferenceAttachments(cited),
            ...agentChatRestoredImageAttachments(restoredImages, text),
        ];
        if (!active) previousAttachments.current = readAgentChatAttachments(terminalId);
        attachments.replaceAll(editAttachments);
        setDraft(() => text);
        setEdit({
            itemId,
            restoreFiles: active?.restoreFiles ?? false,
            // Switching to another message keeps the draft from before the first edit, plus anything appended to the
            // message being left, since the new message's text replaces it unsent.
            previousDraft: active ? draftAfterEditCancel(storedEdit(active)) : previousDraft,
            appendedDraft: '',
        });
        requestAnimationFrame(() => {
            const input = inputReference.current;
            input?.focus();
            input?.setSelectionRange(text.length, text.length);
        });
    };
    const startEdit = (itemId: string, message: string): void => {
        loadRequestId.current += 1;
        const requestId = loadRequestId.current;
        isLoadingImages.current = false;
        const item = snapshot?.items.find((candidate) => candidate.id === itemId);
        const messageImages = item?.type === 'userMessage' ? item.images : undefined;
        const cachedImages = cachedAgentChatMessageImages(messageImages);
        if (cachedImages !== undefined) {
            applyEditStart(itemId, message, cachedImages, draft);
            return;
        }
        if (!messageImages || messageImages.length === 0) {
            applyEditStart(itemId, message, [], draft);
            return;
        }
        isLoadingImages.current = true;
        void readAgentChatMessageImages(terminalId, itemId, messageImages).then((restored) => {
            if (loadRequestId.current !== requestId) return;
            isLoadingImages.current = false;
            const latestSnapshot = cachedAgentChatSnapshot(terminalId);
            if (
                !latestSnapshot ||
                !agentChatEditAvailability(latestSnapshot, itemId, { supportsImages }).canEdit
            )
                return;
            if (!restored) {
                pushToast('error', t('agentChat.edit.imagesRestoreFailed'));
                return;
            }
            applyEditStart(itemId, message, restored, readAgentChatDraft(terminalId));
        });
    };
    useImperativeHandle(options.handleReference, () => ({ startEdit }));
    const cancel = (): void => {
        loadRequestId.current += 1;
        isLoadingImages.current = false;
        if (!active) return;
        const item = snapshot?.items.find((candidate) => candidate.id === active.itemId);
        const lastTurn = snapshot?.turns.at(-1);
        if (
            lastTurn?.status === 'interrupted' &&
            lastTurn.stoppedBy === 'user' &&
            item?.type === 'userMessage' &&
            item.turnId === lastTurn.id
        )
            dismissedStoppedTurnId.current = lastTurn.id;
        attachments.replaceAll(previousAttachments.current);
        previousAttachments.current = [];
        setDraft(() => draftAfterEditCancel(storedEdit(active)));
        setEdit(undefined);
        focusInput();
    };
    /**
     * Up-after-Stop: starts "Edit from here" for the latest manually stopped turn on a bare ArrowUp in an empty
     * composer. Returns `true` when it handled the key (or while an async image load for that edit is already in
     * flight) so prompt history does not open over it.
     */
    const didStartStoppedTurnEdit = ({
        hasPendingQueue,
        isGoalMode,
        isRepeat,
    }: {
        hasPendingQueue: boolean;
        isGoalMode: boolean;
        isRepeat: boolean;
    }): boolean => {
        if (isLoadingImages.current) return true;
        if (isRepeat || active || isGoalMode) return false;
        const target = agentChatStoppedTurnEditTarget(snapshot, {
            canRewind: options.canRewind,
            dismissedTurnId: dismissedStoppedTurnId.current,
            hasPendingQueue,
            supportsImages,
        });
        if (!target) return false;
        startEdit(target.itemId, target.text);
        return true;
    };
    const { filesUnsupportedReason } = options;
    const escapeAction = agentChatEscapeAction(
        { key: 'Escape', isComposing: false, repeat: false },
        { isTurnRunning, isEditing: true },
    );
    const bar: AgentChatEditBarProperties | undefined = active && {
        cancelShortcut: escapeAction === 'cancelEdit' ? 'escape' : undefined,
        filesUnsupportedReason,
        removedTurns: active.removedTurns,
        shouldRestoreFiles: active.restoreFiles,
        onCancel: cancel,
        onRestoreFilesChange: (restoreFiles) => {
            const { itemId, previousDraft, appendedDraft } = storedEdit(active);
            setEdit({ itemId, previousDraft, appendedDraft, restoreFiles });
            focusInput();
        },
    };
    const sendAction = active
        ? agentChatEditSendAction(isTurnRunning, providerName, t)
        : agentChatSendAction(
              {
                  isTurnRunning,
                  isBusy,
                  isPlanMode: snapshot?.planMode === true,
                  isGoalActive: snapshot?.goal?.status === 'active',
                  isQueuedCommand,
              },
              providerName,
              t,
          );
    return {
        isEditing: active !== undefined,
        isQueueing: 'kind' in sendAction && sendAction.kind === 'queue',
        /**
         * The edit bar's props while an edit is in progress.
         */
        bar,
        /**
         * The Send button: "Send edit" while editing, and a planning placeholder while plan mode is on.
         */
        sendAction,
        /**
         * Whether Send is available as far as the Chat goes (`canSend`). A provider rewinds only a settled
         * conversation, so an edit also waits for the running turn to end or be stopped.
         */
        canSend: canSend && !(active && isTurnRunning),
        /**
         * Puts the draft and attachments from before the edit back, with anything appended to the Chat's message
         * meanwhile, and ends it.
         */
        cancel,
        didStartStoppedTurnEdit,
        /**
         * Sends `text` as the edit, or through `sendMessage` as a new message when no edit is in progress. The edit
         * ends as soon as it is on its way, like a sent message leaves the composer; if Server Core refuses it, the
         * edit comes back with `text`, and Cancel then puts back the draft and attachments the composer held at that
         * point.
         */
        submit: async (text: string, sendMessage: () => Promise<void>): Promise<void> => {
            loadRequestId.current += 1;
            isLoadingImages.current = false;
            if (!active) return sendMessage();
            const restoreFiles = active.restoreFiles && filesUnsupportedReason === undefined;
            const savedPreviousAttachments = previousAttachments.current;
            return submitEdit(
                text,
                { ...active, restoreFiles, providerName },
                {
                    onCleared: () => {
                        setEdit(undefined);
                        if (savedPreviousAttachments.length > 0)
                            attachments.restoreUnsent(savedPreviousAttachments);
                        previousAttachments.current = [];
                    },
                    onReturned: () => {
                        previousAttachments.current = readAgentChatAttachments(terminalId);
                        attachments.replaceAll([]);
                        setEdit({
                            itemId: active.itemId,
                            restoreFiles: active.restoreFiles,
                            previousDraft: readAgentChatDraft(terminalId),
                            appendedDraft: '',
                        });
                        setDraft(() => text);
                    },
                },
            );
        },
    };
}
