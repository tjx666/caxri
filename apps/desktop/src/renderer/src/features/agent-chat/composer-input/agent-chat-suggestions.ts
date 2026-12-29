import type { AgentAction } from '@caxri/protocol';
import { AGENT_CHAT_SESSION_HANDOFF_COMMAND } from '@caxri/protocol';

import type { Translate, TranslationKey } from '../../../i18n';
import type { SuggestionKeyHint, SuggestionOption } from '../../../lib/suggestion-options';
import type { SessionReferenceCandidate } from '../../session/session-reference';
import { sessionTitleForDisplay } from '../../session/session-title';
import {
    isAgentChatAppCommandInvocation,
    isAgentChatGoalAction,
} from './agent-chat-slash-commands';

/**
 * A command row. A Caxri-run row ends its description with a `Caxri` tag, so it reads apart from the provider's own
 * commands; a row that cannot run now (`unavailableReason`) shows that reason in place of its description.
 */
export function agentChatActionSuggestion(
    action: AgentAction,
    { isCaxri = false, unavailableReason }: { isCaxri?: boolean; unavailableReason?: string } = {},
): SuggestionOption {
    const description = unavailableReason ?? action.description;
    return {
        key: action.invocation,
        label: action.invocation,
        isLabelLiteral: true,
        ...(unavailableReason !== undefined && { isDisabled: true }),
        ...(action.argumentHint && { hint: action.argumentHint }),
        ...(description && { description: isCaxri ? `${description} · Caxri` : description }),
    };
}

export function agentChatSessionSuggestion(
    candidate: SessionReferenceCandidate,
    t?: Translate,
): SuggestionOption {
    return {
        key: `session-${candidate.sessionId}`,
        label: t ? sessionTitleForDisplay(candidate.title, t) : candidate.title,
        isLabelLiteral: false,
        ...(candidate.projectTitle && { description: candidate.projectTitle }),
    };
}

/**
 * The `@` list's rows. Each names its Project; a title that more than one row shares (compared case-insensitively) also
 * carries when that Session was last opened, since two Sessions in one Project can share a title.
 */
export function agentChatSessionSuggestions(
    candidates: readonly SessionReferenceCandidate[],
    openedAt: ReadonlyMap<string, number>,
    t?: Translate,
): SuggestionOption[] {
    const counts = new Map<string, number>();
    for (const { title } of candidates) {
        const key = title.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return candidates.map((candidate) => {
        const suggestion = agentChatSessionSuggestion(candidate, t);
        const opened = openedAt.get(candidate.sessionId);
        return opened !== undefined && (counts.get(candidate.title.toLowerCase()) ?? 0) > 1
            ? { ...suggestion, openedAt: opened }
            : suggestion;
    });
}

function commandEnterHintKey(
    highlighted: AgentAction | undefined,
    isTurnRunning: boolean,
): TranslationKey {
    if (highlighted && isAgentChatGoalAction(highlighted)) return 'agentChat.slash.keyHintInsert';
    if (!isTurnRunning || !highlighted) return 'agentChat.slash.keyHintRun';
    if (isAgentChatAppCommandInvocation(highlighted.invocation))
        return 'agentChat.slash.keyHintRun';
    if (
        highlighted.kind === 'skill' ||
        highlighted.invocation === `/${AGENT_CHAT_SESSION_HANDOFF_COMMAND}`
    )
        return 'agentChat.slash.keyHintSteer';
    return 'agentChat.slash.keyHintQueue';
}

/**
 * The keys a suggestion list's `meta` footer names, always ending in Escape. A list with no row to choose offers only
 * Escape, so it never promises an Enter that would send the draft instead. The commands list names what Enter does to
 * the `highlighted` row: "to insert" for `/goal`, and while a turn runs, "to run" for local Caxri app commands, "to
 * steer" for steerable skills and `/new-session`, and "to queue" for turn-exclusive provider control commands.
 */
export function agentChatSuggestionFooter(
    list: 'commands' | 'history' | 'sessions',
    hasMatches: boolean,
    highlighted: AgentAction | undefined,
    t: Translate,
    options?: { isTurnRunning?: boolean },
): SuggestionKeyHint[] {
    const dismiss = { keys: 'Esc', action: t('common.keyHint.dismiss') };
    if (!hasMatches) return [dismiss];
    const move = { keys: '↑↓', action: t('common.keyHint.move') };
    switch (list) {
        case 'commands': {
            return [
                move,
                { keys: 'Tab', action: t('agentChat.slash.keyHintComplete') },
                {
                    keys: 'Enter',
                    action: t(commandEnterHintKey(highlighted, options?.isTurnRunning === true)),
                },
                dismiss,
            ];
        }
        case 'history': {
            return [move, { keys: 'Enter', action: t('agentChat.history.keyHintFill') }, dismiss];
        }
        case 'sessions': {
            return [move, { keys: 'Enter', action: t('agentChat.slash.keyHintCite') }, dismiss];
        }
    }
}

/**
 * The `@` list's progress row while the chosen Session is condensed into a reference file.
 */
export function agentChatSessionPreparingText(title: string, t: Translate): string {
    return t('agentChat.slash.preparingSession', { title });
}

/**
 * The caret the `@` Sessions list follows after the input reports a selection. A `select` event alone does not place
 * it: focus moving into a restored draft (showing the Chat, switching Sessions) reports one too, and a draft saved
 * ending in `@word` must not open the list before the user touches it. Once the user has edited the draft or moved the
 * caret (`current` is set), every selection moves it.
 */
export function agentChatSelectionCaret(
    current: number | undefined,
    selectionStart: number,
): number | undefined {
    return current === undefined ? undefined : selectionStart;
}

const CARET_KEYS = new Set([
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'End',
    'Home',
    'PageDown',
    'PageUp',
]);

/**
 * Whether a key released in the composer moved its caret on the user's behalf, so the `@` Sessions list may open at it.
 * A chord with Command, Control, or Option does not count: one that switches Sessions (`ctrl+alt+arrowleft`) is often
 * released over the composer it just focused.
 */
export function isAgentChatCaretKey(event: {
    altKey: boolean;
    ctrlKey: boolean;
    key: string;
    metaKey: boolean;
}): boolean {
    return CARET_KEYS.has(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey;
}

/**
 * Whether a key-up in the composer ends a caret move that started there: the released key is the unmodified caret key
 * the composer last saw pressed (`pressedKey`, see {@link isAgentChatCaretKey}). A chord releases its modifiers in any
 * order, so a Session switch whose Option comes up before its arrow would otherwise look like a plain arrow press on
 * the composer it just focused, which never saw the arrow go down.
 */
export function isAgentChatCaretKeyRelease(
    pressedKey: string | undefined,
    event: { altKey: boolean; ctrlKey: boolean; key: string; metaKey: boolean },
): boolean {
    return pressedKey === event.key && isAgentChatCaretKey(event);
}
