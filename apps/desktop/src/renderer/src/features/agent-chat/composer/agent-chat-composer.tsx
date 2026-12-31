import type { RefObject } from 'react';
import { useState } from 'react';

import type { AgentChatActivity, AgentChatCommand, AgentChatQueuedMessage } from '@caxri/protocol';
import { CAXRI_SKILL_NAME } from '@caxri/protocol';

import { useTranslation } from '../../../i18n';
import { useTerminal } from '../../../stores/selectors';
import { usePaneViewSession } from '../../workbench/pane-view-session';
import { agentChatLiveGoalActivity } from '../activity/agent-chat-goal-row';
import { useAgentChatAppCommands } from '../app-commands/use-agent-chat-app-commands';
import { AgentChatAttachmentList } from '../attachments/agent-chat-attachment-list';
import { isAgentChatSkillAttachment } from '../composer-input/agent-chat-drafts';
import { AgentChatSuggestionMenu } from '../composer-input/agent-chat-suggestion-menu';
import type { AgentChatComposerView } from '../composer-snapshot/agent-chat-composer-snapshot';
import { useAgentChatAttachments } from '../hooks/use-agent-chat-attachments';
import { useAgentChatCommandMenu } from '../hooks/use-agent-chat-command-menu';
import { useAgentChatComposerCommand } from '../hooks/use-agent-chat-composer-command';
import type { AgentChatComposerEditOptions } from '../hooks/use-agent-chat-composer-edit';
import { useAgentChatComposerEnter } from '../hooks/use-agent-chat-composer-enter';
import { useAgentChatComposerInput } from '../hooks/use-agent-chat-composer-input';
import { useAgentChatComposerSend } from '../hooks/use-agent-chat-composer-send';
import { useAgentChatDraft } from '../hooks/use-agent-chat-draft';
import { useAgentChatDraftStash } from '../hooks/use-agent-chat-draft-stash';
import type { AgentChatDropHandlers } from '../hooks/use-agent-chat-file-input';
import { useAgentChatHandoff } from '../hooks/use-agent-chat-handoff';
import { useAgentChatImagePlaceholders } from '../hooks/use-agent-chat-image-placeholders';
import { useAgentChatPromptHistory } from '../hooks/use-agent-chat-prompt-history';
import { useAgentChatSessionMenu } from '../hooks/use-agent-chat-session-menu';
import { useAgentChatStop } from '../hooks/use-agent-chat-stop';
import type { AgentChatPendingMessage } from '../transcript/agent-chat-pending';
import { AgentChatComposerActions } from './agent-chat-composer-actions';
import { AgentChatComposerEditor } from './agent-chat-composer-editor';
import { agentChatComposerPrompt } from './agent-chat-composer-keys';
import { AgentChatComposerNotices } from './agent-chat-composer-notices';
import { AgentChatComposerStrip } from './agent-chat-composer-strip';
import type { AgentChatComposerInput } from './agent-chat-composer-view';
import { AgentChatDropOverlay } from './agent-chat-drop-overlay';
import { agentChatNextQueuedId } from './agent-chat-queue';
import type { agentChatSendBlock } from './send/agent-chat-send-tooltip';
import { agentChatSendLabels } from './send/agent-chat-send-tooltip';

/**
 * How many recent Sessions the composer's Add menu offers to cite, as the Codex app lists a handful of recent chats.
 */
const RECENT_SESSION_LIMIT = 5;

interface AgentChatComposerProperties {
    /**
     * The running turn, which a message steers and Stop interrupts.
     */
    activeTurnId: string | undefined;
    /**
     * What the Chat is doing, shown as a status tab on top of the input.
     */
    activity: AgentChatActivity | undefined;
    /**
     * Whether the context meter offers Details (`AgentChatHostCapabilities`).
     */
    canOpenContext: boolean;
    /**
     * Whether the permission menu offers "Use as Project default" (`AgentChatHostCapabilities`).
     */
    canSaveProjectDefault: boolean;
    /**
     * The provider's slash commands, from the projection.
     */
    commands: readonly AgentChatCommand[] | undefined;
    /**
     * Receives the composer's drop handlers so the whole Chat, not only this card, takes a dropped file: dragging all
     * the way down to the input is a long trip.
     */
    dropHandlersReference: RefObject<AgentChatDropHandlers | null>;
    edit: AgentChatComposerEditOptions;
    hasPendingTimelineMessage?: boolean;
    inputReference: RefObject<AgentChatComposerInput | null>;
    /**
     * Whether a message sent now waits in the queue (`isAgentChatBusy`).
     */
    isBusy: boolean;
    isQueuePaused: boolean;
    /**
     * Whether the Chat is on screen in the active pane (see `AgentChatPane`).
     */
    isShown: boolean;
    /**
     * Opens a background task's tab beside the Chat; absent where the host cannot (see `canOpenBesideChat`).
     */
    onOpenTask: ((taskId: string) => void) | undefined;
    /**
     * Runs once a message left this composer (it shows as pending at once), or after Server Core accepted a slash
     * command it ran. The pane uses it to scroll the timeline to the latest entry.
     */
    onSent?: () => void;
    /**
     * Messages sent to wait in the queue that the projection does not list yet (`agent-chat-pending.ts`).
     */
    pendingQueue: readonly AgentChatPendingMessage[];
    /**
     * The provider's suggested next message, which the empty input offers and Tab accepts.
     */
    promptSuggestion: string | undefined;
    /**
     * The provider catalog's display name, for the placeholder and the toast that says it takes no images.
     */
    providerName: string;
    queue: readonly AgentChatQueuedMessage[] | undefined;
    /**
     * Why the Chat refuses a message right now (`agentChatSendBlock`), or `undefined` when it accepts one.
     */
    sendBlock: ReturnType<typeof agentChatSendBlock>;
    /**
     * The permission, model, effort, and context usage the action row shows, and the sent prompts ArrowUp recalls.
     */
    snapshot: AgentChatComposerView['snapshot'];
    /**
     * Whether the provider's Chat accepts image input (`capabilities.chatImages`).
     */
    supportsImages: boolean;
    terminalId: string;
}

/**
 * The actions menu's Caxri skill switch, which attaches or removes the skill's card.
 */
function caxriSkillToggle(
    images: ReturnType<typeof useAgentChatAttachments>,
    focusInput: () => void,
): { isAttached: boolean; onChange: (isAttached: boolean) => void } {
    const card = images.attachments.find(
        (attachment) =>
            isAgentChatSkillAttachment(attachment) && attachment.skill === CAXRI_SKILL_NAME,
    );
    return {
        isAttached: card !== undefined,
        onChange: (isAttached) => {
            if (isAttached) images.addSkill(CAXRI_SKILL_NAME);
            else if (card) images.remove(card.id);
            focusInput();
        },
    };
}

/**
 * The composer wrapper's classes. It owns `--agent-chat-composer-frame`, the border color the card and the composer
 * strip share, so the strip lights up with the card while a drop hovers it (`--accent`). Focus deliberately leaves the
 * border unchanged, as in Codex and other Agent apps: the caret alone marks the focused input.
 */
function composerFrameClassName(isDragOver: boolean): string {
    return isDragOver
        ? 'relative [--agent-chat-composer-frame:var(--accent)]'
        : 'relative [--agent-chat-composer-frame:var(--border)]';
}

/**
 * Message input. Enter sends, Shift+Enter adds a line. While a turn runs (or the context compacts), Enter steers the
 * message into the running turn and Cmd+Enter queues it for after the turn (`agentChatSubmitDelivery`); queued messages
 * wait as cards above the input, and Enter in an empty input sends the first of them now. Escape or the Stop button
 * that replaces Send while the input is empty interrupts the turn. Images can be pasted, dropped, or picked from the
 * `+` menu's Files when the provider accepts them; any other dropped or picked file, Files entry, or Editor tab, and an
 * image in a format or size the provider cannot take, is inserted as its path. Text pasted past
 * `agentChat.longPasteThreshold` is saved to a file and the message cites it instead, with a notice whose Paste as Text
 * undoes that; Cmd+Shift+V pastes as text without the conversion. A drag anywhere over the Chat tints the whole pane
 * with a one-line caption. While a turn runs and something is typed, Send wears the steer glyph and its tooltip lists
 * what Enter and Cmd+Enter do. A disabled Send says why in its tooltip, and an Enter it refuses says the same in the
 * strip for two seconds and through the live region. A leading `/` or `$` offers the provider's commands and the
 * discovered skills, and a word that starts with `@` offers other Sessions whose conversation the message can cite;
 * both lists show only while the input has focus. It shares the timeline's centered column so the input lines up with
 * the conversation, and keeps the activity row, attachments, the input, and its actions inside one card so they read as
 * a single control. The action row picks the model and effort for the next turn and shows how full the context window
 * is. Clicking Send, Stop, or a chip or queue action hands focus back to the input, since each of those controls
 * disables or unmounts itself and would otherwise drop focus to the document body. The unsent text survives switching
 * Sessions and restarting Caxri, ArrowUp on an empty input lists the prompts this Chat already sent, and Ctrl+S stashes
 * the draft for later. "Edit from here" on an earlier message (`useAgentChatComposerEdit`) puts its text in the input
 * and the edit bar above it; sending then rewinds the Chat to before that message and sends the draft in its place, and
 * Escape or Cancel puts the previous draft back.
 */
/**
 * Picks the first active composer notice in priority order.
 */
function resolveComposerNotice(
    composerNotice: string | undefined,
    sideChatNotice: string | undefined,
    stashNotice: string | undefined,
    confirmSendAsText: string | undefined,
): string | undefined {
    return composerNotice ?? sideChatNotice ?? stashNotice ?? confirmSendAsText;
}

/**
 * The bottom composer card of an Agent Chat: a strip above the input, the message box, and the actions below.
 */
export function AgentChatComposer(properties: AgentChatComposerProperties) {
    const { t } = useTranslation();
    const {
        activeTurnId,
        activity,
        commands,
        dropHandlersReference,
        edit: editOptions,
        hasPendingTimelineMessage = false,
        inputReference,
        isBusy,
        isQueuePaused,
        isShown,
        onOpenTask,
        onSent,
        pendingQueue,
        promptSuggestion,
        providerName,
        queue,
        sendBlock,
        snapshot,
        supportsImages,
        terminalId,
    } = properties;
    const focusInput = (): void => inputReference.current?.focus();
    const images = useAgentChatAttachments(terminalId);
    const { clearDraft, draft, restoreQueued, setDraft } = useAgentChatDraft({
        addCards: images.addCards,
        inputReference,
        terminalId,
    });
    const terminal = useTerminal(terminalId);
    const workbenchRoot = usePaneViewSession()?.rootPath;
    /**
     * The suggestion lists float over the card's top edge, so they show only while the input has focus: otherwise one
     * left open stays over whatever the user moved to, such as the edit bar's controls.
     */
    const [isInputFocused, setInputFocused] = useState(false);
    const appCommands = useAgentChatAppCommands(terminalId);
    const menu = useAgentChatCommandMenu({
        appActions: appCommands.actions,
        commands,
        draft,
        isInputFocused,
        terminalId,
        unavailable: appCommands.unavailable,
    });
    const sessionMenu = useAgentChatSessionMenu({
        currentSessionId: terminal?.sessionId,
        draft,
        inputReference,
        isInputFocused,
        isShown,
        isSuppressed: menu.isOpen,
        root: workbenchRoot,
        setDraft,
    });
    const { continueInNewChat, isContinuing } = useAgentChatHandoff({
        clearDraft,
        draft,
        providerName,
        terminal,
    });
    // Compaction runs as a turn on Claude and ACP, but cannot take steered input: keep Stop available while routing
    // composer input through the busy/queue path instead of "Steer into this turn".
    const hasActiveTurn = activeTurnId !== undefined;
    const isCompacting = activity?.kind === 'compacting';
    const canStop = hasActiveTurn || isCompacting;
    const isTurnRunning = hasActiveTurn && !isCompacting;
    const stash = useAgentChatDraftStash({
        attachments: images.attachments,
        clearAttachments: images.clearSent,
        draft,
        inputReference,
        restoreAttachments: images.restoreUnsent,
        setDraft,
        terminalId,
    });
    const { isStopping, stop } = useAgentChatStop({ activeTurnId, terminalId });
    const goalActivity = agentChatLiveGoalActivity(snapshot?.goal, activity, isStopping);
    const placeholders = useAgentChatImagePlaceholders({ draft, images, inputReference, setDraft });
    const { fileInput, isAttaching, pastePlainText, pathPills } = useAgentChatComposerInput({
        draft,
        dropHandlersReference,
        images,
        inputReference,
        providerName,
        reserveImageTokens: placeholders.reserve,
        sessionDrop: {
            verdict: sessionMenu.sessionDropVerdict,
            reference: sessionMenu.referenceSessionId,
        },
        setDraft,
        supportsImages,
        terminalId,
    });
    const send = useAgentChatComposerSend({
        appCommandFor: appCommands.commandFor,
        canSend: sendBlock === undefined,
        clearDraft,
        commands,
        draft,
        edit: {
            inputReference,
            isBusy,
            isTurnRunning,
            options: editOptions,
            providerName,
            snapshot,
            supportsImages,
        },
        focusInput,
        hasQueue: (queue?.length ?? 0) + pendingQueue.length > 0,
        images,
        // A Session chosen from the `@` list is not in the draft until its reference is written.
        isAttaching: isAttaching || sessionMenu.isPreparing,
        onSent: () => {
            onSent?.();
            stash.restoreAfterSend();
        },
        setDraft,
        terminalId,
    });
    // The turn review's "Back to Chat and Send" sends the message from outside the composer.
    useAgentChatComposerCommand(terminalId, 'send', send.isSendable, () => {
        void send.submit();
    });
    const history = useAgentChatPromptHistory({
        draft,
        hasAttachments: images.attachments.length > 0,
        inputReference,
        isEditing: send.edit.isEditing,
        items: snapshot?.items,
        onArrowUpEmpty: (isRepeat) =>
            send.edit.didStartStoppedTurnEdit({
                hasPendingQueue:
                    pendingQueue.length > 0 || hasPendingTimelineMessage || send.isSending,
                isGoalMode: send.goalMode.isOn,
                isRepeat,
            }),
        setDraft,
    });
    const nextQueuedId = agentChatNextQueuedId(
        queue,
        isTurnRunning,
        isCompacting || snapshot?.queuePauseReason === 'usageGuard',
    );
    const { offeredSuggestion, placeholder } = agentChatComposerPrompt(
        {
            edit: send.edit,
            goalMode: send.goalMode,
            isTurnRunning,
            nextQueuedId,
            promptSuggestion,
            stash,
        },
        t,
    );
    const sendState = {
        block: sendBlock,
        hasContent: send.hasContent,
        isAttaching,
        isPreparingReference: sessionMenu.isPreparing,
        isResume: send.isResume,
        isSending: send.isSending,
    };
    const composerKeys = useAgentChatComposerEnter({
        canStop,
        cancelEdit: send.edit.cancel,
        clearAttachments: () => images.clearSent(images.attachments),
        hasPendingQueue: pendingQueue.length > 0,
        isBusy,
        isEditing: send.edit.isEditing,
        isSendable: send.isSendable,
        isTurnRunning,
        nextQueuedId,
        offeredSuggestion,
        pastePlainText,
        sendAction: send.edit.sendAction,
        sendState,
        stop,
        submit: send.submit,
        terminalId,
    });
    const notice = resolveComposerNotice(
        composerKeys.notice,
        send.sideChatNotice,
        stash.notice,
        menu.confirmsSendAsText ? t('agentChat.slash.confirmSendAsText') : undefined,
    );
    return (
        <div className="mx-auto w-full max-w-3xl px-4 pt-1 pb-3">
            <AgentChatDropOverlay {...fileInput.dropOverlay} supportsImages={supportsImages} />
            <div className={composerFrameClassName(fileInput.isDragOver)}>
                <AgentChatComposerStrip
                    activeTurnId={activeTurnId}
                    activity={activity}
                    goalActivity={goalActivity}
                    isQueuePaused={isQueuePaused}
                    isShown={isShown}
                    isTurnRunning={isTurnRunning}
                    pendingQueue={pendingQueue}
                    queue={queue}
                    snapshot={snapshot}
                    terminalId={terminalId}
                    onOpenTask={onOpenTask}
                    onQueueAction={focusInput}
                    onQueueEdit={restoreQueued}
                >
                    <AgentChatComposerNotices
                        activeTurnId={activeTurnId}
                        activity={activity}
                        edit={send.edit.bar}
                        isActivityInGoalRow={goalActivity !== undefined}
                        isContinuing={isContinuing}
                        isEditing={send.edit.isEditing}
                        isOnScreen={isShown}
                        notice={notice}
                        snapshot={snapshot}
                        terminalId={terminalId}
                        onCompact={send.compact}
                        onContinueInNewChat={continueInNewChat}
                    />
                </AgentChatComposerStrip>
                <ComposerFormBody
                    canStop={canStop}
                    composerKeys={composerKeys}
                    draft={draft}
                    fileInput={fileInput}
                    focusInput={focusInput}
                    history={history}
                    images={images}
                    isAttaching={isAttaching}
                    isStopping={isStopping}
                    menu={menu}
                    pathPills={pathPills}
                    placeholder={placeholder}
                    placeholders={placeholders}
                    properties={properties}
                    send={send}
                    sendState={sendState}
                    sessionMenu={sessionMenu}
                    setDraft={setDraft}
                    setInputFocused={setInputFocused}
                    stash={stash}
                    stop={stop}
                    isTurnRunning={isTurnRunning}
                />
            </div>
        </div>
    );
}

function ComposerFormBody({
    canStop,
    composerKeys,
    draft,
    fileInput,
    focusInput,
    history,
    images,
    isAttaching,
    isStopping,
    isTurnRunning,
    menu,
    pathPills,
    placeholder,
    placeholders,
    properties,
    send,
    sendState,
    sessionMenu,
    setDraft,
    setInputFocused,
    stash,
    stop,
}: {
    canStop: boolean;
    composerKeys: ReturnType<typeof useAgentChatComposerEnter>;
    draft: string;
    fileInput: ReturnType<typeof useAgentChatComposerInput>['fileInput'];
    focusInput: () => void;
    history: ReturnType<typeof useAgentChatPromptHistory>;
    images: ReturnType<typeof useAgentChatAttachments>;
    isAttaching: boolean;
    isStopping: boolean;
    isTurnRunning: boolean;
    menu: ReturnType<typeof useAgentChatCommandMenu>;
    pathPills: ReturnType<typeof useAgentChatComposerInput>['pathPills'];
    placeholder: string;
    placeholders: ReturnType<typeof useAgentChatImagePlaceholders>;
    properties: AgentChatComposerProperties;
    send: ReturnType<typeof useAgentChatComposerSend>;
    sendState: Parameters<typeof agentChatSendLabels>[1];
    sessionMenu: ReturnType<typeof useAgentChatSessionMenu>;
    setDraft: (update: (current: string) => string) => void;
    setInputFocused: (isFocused: boolean) => void;
    stash: ReturnType<typeof useAgentChatDraftStash>;
    stop: () => void;
}) {
    const { t } = useTranslation();
    const {
        canOpenContext,
        canSaveProjectDefault,
        inputReference,
        snapshot,
        supportsImages,
        terminalId,
    } = properties;
    const caxriSkill = caxriSkillToggle(images, focusInput);
    const { sendKeys, sendShortcut, sendTooltip } = agentChatSendLabels(
        send.edit.sendAction,
        sendState,
        t,
    );
    const stopAndFocus = (): void => {
        stop();
        focusInput();
    };
    return (
        <form
            className="flex flex-col rounded-lg border border-(--agent-chat-composer-frame) bg-surface transition-[border-color]"
            onSubmit={send.submitForm}
        >
            <AgentChatSuggestionMenu
                commandMenu={menu}
                historyMenu={history}
                isTurnRunning={isTurnRunning}
                sessionMenu={sessionMenu}
                onChooseCommand={(index) => {
                    const action = menu.matches[index];
                    if (!menu.isUnavailable(action)) send.choose(action);
                }}
            />
            <AgentChatAttachmentList
                attachments={images.attachments}
                isGoalMode={send.goalMode.isOn}
                pendingCount={images.readingCount}
                preview={placeholders.preview}
                onRemove={placeholders.removeAttachment}
            />
            <AgentChatComposerEditor
                composerKeys={composerKeys}
                draft={draft}
                goalMode={send.goalMode}
                history={history}
                imagePlaceholders={placeholders}
                inputReference={inputReference}
                isEditing={send.edit.isEditing}
                knownInvocations={menu.knownInvocations}
                menu={menu}
                menuActions={{ choose: send.choose, complete: send.complete }}
                pathPills={pathPills}
                placeholder={placeholder}
                sessionMenu={sessionMenu}
                setDraft={setDraft}
                setInputFocused={setInputFocused}
                stash={stash}
                terminalId={terminalId}
                onPaste={fileInput.onPaste}
            />
            <AgentChatComposerActions
                canAttachImages={supportsImages}
                canOpenContext={canOpenContext}
                canSaveProjectDefault={canSaveProjectDefault}
                caxriSkill={caxriSkill}
                isAttaching={isAttaching || sessionMenu.isPreparing}
                isQueueing={send.edit.isQueueing}
                isResume={send.isResume}
                isSendable={send.isSendable || send.isResume}
                isStopping={isStopping}
                recentSessions={sessionMenu.recentCandidates(RECENT_SESSION_LIMIT)}
                sendAction={send.edit.sendAction}
                sendKeys={sendKeys}
                sendShortcut={sendShortcut}
                sendTooltip={sendTooltip}
                showsStop={canStop && !send.hasContent}
                snapshot={snapshot}
                terminalId={terminalId}
                onCompact={send.compact}
                onGoal={send.goalMode.enter}
                onPick={fileInput.pick}
                onPickPaths={fileInput.pickPaths}
                onPicked={focusInput}
                onReferenceSession={sessionMenu.reference}
                onStop={stopAndFocus}
                onTurnOffGoalMode={send.goalMode.isOn ? send.goalMode.exit : undefined}
            />
        </form>
    );
}
