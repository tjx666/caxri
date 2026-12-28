import type { Translate } from '../../../i18n';
import {
    agentChatComposerPlaceholder,
    agentChatEscapeAction,
    agentChatSubmitDelivery,
} from '../transcript/agent-chat-presentation';

/**
 * The fields of a composer `keydown` the Chat's shortcuts read; `isComposing` comes from `isImeComposing`.
 */
export interface AgentChatComposerKey {
    altKey: boolean;
    ctrlKey: boolean;
    isComposing: boolean;
    key: string;
    metaKey: boolean;
    repeat: boolean;
    shiftKey: boolean;
}

export type AgentChatComposerKeyAction =
    | { kind: 'cancelEdit' }
    | { kind: 'sendQueued'; id: string }
    | { kind: 'stop' }
    | { kind: 'submit'; delivery: 'queue' | 'steer' | undefined };

/**
 * What a key in the message input does once prompt history and the suggestion lists passed on it: Escape interrupts a
 * running turn, else cancels an "Edit from here" in progress, and Enter sends, steers a running turn, or (with Cmd/Ctrl
 * during a turn, or while the Chat is otherwise busy) queues. Enter (with or without Cmd/Ctrl) in an empty composer
 * sends the head of the queue now instead, as its Steer or Send now button would, since an empty message has nothing
 * else to send. `undefined` leaves the key to the editor.
 */
export function agentChatComposerKeyAction(
    key: AgentChatComposerKey,
    state: {
        canStop?: boolean;
        isBusy: boolean;
        isEditing: boolean;
        isTurnRunning: boolean;
        /**
         * The queued message an empty composer's Enter sends now (`agentChatNextQueuedId`); left out while the composer
         * holds text or images, edits an earlier message, or is still sending one (the input clears before the message
         * reaches the queue, so a quick second Enter would otherwise send an older entry).
         */
        nextQueuedId?: string;
    },
): AgentChatComposerKeyAction | undefined {
    const escape = agentChatEscapeAction(key, {
        isEditing: state.isEditing,
        isTurnRunning: state.canStop ?? state.isTurnRunning,
    });
    if (escape) return { kind: escape };
    const delivery = agentChatSubmitDelivery(key, state);
    if (!delivery) return undefined;
    // A held Enter repeats right after the message it sent cleared the input; that repeat must not send the queue too.
    if (state.nextQueuedId !== undefined && !key.repeat)
        return { kind: 'sendQueued', id: state.nextQueuedId };
    return { kind: 'submit', delivery: delivery === 'send' ? undefined : delivery };
}

/**
 * Whether a composer key is Ctrl+C, which empties the composer as it does in Claude Code's and Codex's prompt. On macOS
 * Cmd+C stays Copy, so the chord is free; the caller still leaves it to Copy over a selection, which is what it means
 * on Windows and Linux. Outside IME composition only, where Ctrl+C can belong to the input method.
 */
export function isAgentChatClearKey(
    key: Pick<
        AgentChatComposerKey,
        'altKey' | 'ctrlKey' | 'isComposing' | 'key' | 'metaKey' | 'shiftKey'
    >,
): boolean {
    return (
        key.ctrlKey &&
        !key.altKey &&
        !key.metaKey &&
        !key.shiftKey &&
        !key.isComposing &&
        key.key.toLowerCase() === 'c'
    );
}

/**
 * Whether a composer key is Cmd+Shift+V (Ctrl+Shift+V off macOS), "paste as plain text": the clipboard's text goes in
 * as typed rather than through the long-paste file. Shift changes `key` to `V` on most layouts, so case is ignored.
 */
export function isAgentChatPlainPasteKey(
    key: Pick<AgentChatComposerKey, 'altKey' | 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'>,
): boolean {
    return (
        (key.metaKey || key.ctrlKey) && key.shiftKey && !key.altKey && key.key.toLowerCase() === 'v'
    );
}

/**
 * The empty composer's placeholder and the provider's suggested next message it offers
 * (`currentAgentChatPromptSuggestion`), as Claude Code's prompt does. Another placeholder that tells the user what an
 * empty input's keys do (a Ctrl+S stash, Goal mode, Enter sending the queue) or an "Edit from here" in progress takes
 * the input instead, so no suggestion is offered then.
 */
export function agentChatComposerPrompt(
    state: {
        edit: { isEditing: boolean; sendAction: { placeholder: string } };
        goalMode: { isOn: boolean };
        isTurnRunning: boolean;
        nextQueuedId: string | undefined;
        promptSuggestion: string | undefined;
        stash: { hasStash: boolean };
    },
    t: Translate,
): { offeredSuggestion: string | undefined; placeholder: string } {
    const flags = {
        hasNextQueued: state.nextQueuedId !== undefined,
        hasStash: state.stash.hasStash,
        isEditing: state.edit.isEditing,
        isGoalMode: state.goalMode.isOn,
        isTurnRunning: state.isTurnRunning,
    };
    const isClaimed = flags.hasNextQueued || flags.hasStash || flags.isEditing || flags.isGoalMode;
    const offeredSuggestion = isClaimed ? undefined : state.promptSuggestion;
    const placeholder = agentChatComposerPlaceholder(
        state.edit.sendAction,
        { ...flags, offeredSuggestion },
        t,
    );
    return { offeredSuggestion, placeholder };
}

/**
 * Whether a composer key accepts the offered suggestion: a plain Tab, outside IME composition, in an empty input. Any
 * other Tab in an empty input keeps moving focus as it does without a suggestion; one in an input holding text indents
 * (`agentChatIndentation`).
 */
export function isAgentChatAcceptSuggestionKey(
    key: Pick<
        AgentChatComposerKey,
        'altKey' | 'ctrlKey' | 'isComposing' | 'key' | 'metaKey' | 'shiftKey'
    >,
    value: string,
): boolean {
    return (
        key.key === 'Tab' &&
        !key.altKey &&
        !key.ctrlKey &&
        !key.metaKey &&
        !key.shiftKey &&
        !key.isComposing &&
        value === ''
    );
}
