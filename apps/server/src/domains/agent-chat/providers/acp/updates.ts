import type {
    AgentChatCommand,
    AgentChatItem,
    AgentChatPatchOperation,
    AgentChatPlan,
    AgentChatSnapshot,
    AgentChatTurn,
} from '@caxri/protocol';
import { MAX_AGENT_CHAT_TEXT_LENGTH } from '@caxri/protocol';

import { clip, isCompactCommand, isRecord } from '../../chat-items';
import { isHiddenContinuePrompt } from '../../continuation/transient-network-error';
import type { AcpDialect } from './dialect';
import type { AcpToolCall, AcpToolPresentation } from './items';
import { acpCommands, acpToolCallId, mapAcpPlan, mapAcpToolCall, mergeAcpToolCall } from './items';
import type { AcpReplay } from './replay';
import {
    createAcpReplay,
    finalizeAcpReplay,
    finishReplayedCompactionTurn,
    foldAcpReplay,
} from './replay';

/**
 * Picks the dialect-owned update hooks that `AcpChatSession` forwards verbatim to `AcpUpdates`.
 */
export function acpDialectUpdates(
    dialect: AcpDialect,
): Pick<
    AcpUpdatesHost,
    | 'commands'
    | 'displayText'
    | 'inBandTurnError'
    | 'isNoOpCompaction'
    | 'nativeGoal'
    | 'presentation'
    | 'shouldIgnoreToolCallId'
    | 'toolCallPlan'
> {
    return {
        presentation: dialect.presentation,
        ...(dialect.nativeGoal && { nativeGoal: true }),
        ...(dialect.commands && { commands: dialect.commands }),
        ...(dialect.shouldIgnoreToolCallId && {
            shouldIgnoreToolCallId: dialect.shouldIgnoreToolCallId,
        }),
        ...(dialect.toolCallPlan && { toolCallPlan: dialect.toolCallPlan }),
        ...(dialect.displayText && { displayText: dialect.displayText }),
        ...(dialect.isNoOpCompaction && { isNoOpCompaction: dialect.isNoOpCompaction }),
        ...(dialect.inBandTurnError && { inBandTurnError: dialect.inBandTurnError }),
    };
}

type Json = Record<string, unknown>;

/**
 * The text item deltas currently stream into. Its text is mirrored here so the item can be closed (re-sent with
 * `streaming: false`) when a tool call or the other text kind interrupts it, without reading the projection back.
 */
interface StreamingText {
    id: string;
    type: 'agentMessage' | 'reasoning';
    turnId?: string;
    text: string;
}

export interface AcpUpdatesHost {
    apply: (operations: AgentChatPatchOperation[]) => void;
    /**
     * The running turn's id, which live items belong to.
     */
    activeTurnId: () => string | undefined;
    /**
     * The active ACP session id, used to distinguish forwarded child tool calls from the root session.
     */
    sessionId?: () => string | undefined;
    presentation: AcpToolPresentation;
    /**
     * Whether `available_commands_update` marks `/goal` as the provider's native goal command.
     */
    nativeGoal?: boolean;
    /**
     * Provider-specific slash command filtering and tagging over `available_commands_update`.
     */
    commands?: (available: unknown) => AgentChatCommand[];
    /**
     * Whether a tool call id belongs to a forwarded child session and should be ignored in the parent timeline.
     */
    shouldIgnoreToolCallId?: (toolCallId: string, sessionId: string | undefined) => boolean;
    /**
     * Intercepts a checklist tool call (such as Antigravity's `update_steps`) into `snapshot.plan` without rendering a
     * generic tool call row.
     */
    toolCallPlan?: (
        call: AcpToolCall,
        turnId: string | undefined,
    ) => { handled: true; plan?: AgentChatPlan } | undefined;
    /**
     * What the user typed, when the provider replays a user message wrapped for the model.
     */
    displayText?: (content: Json | undefined) => string | undefined;
    /**
     * Whether a completed `/compact` turn was a no-op, so replay omits the `compacted` notice.
     */
    isNoOpCompaction?: AcpDialect['isNoOpCompaction'];
    /**
     * Extracts an in-band fatal turn error from a turn's items so replay does not treat a failed `/compact` turn as
     * completed.
     */
    inBandTurnError?: AcpDialect['inBandTurnError'];
    /**
     * The Chat state a `config_option_update` changes, such as the reasoning effort.
     */
    configState?: (configOptions: unknown) => Partial<AgentChatSnapshot> | undefined;
    /**
     * A live tool call changed, after its update was merged; `isDeclined` says the user declined it. A `session/load`
     * replay reports none.
     */
    onToolCall?: (call: AcpToolCall, isDeclined: boolean) => void;
    /**
     * Live assistant text or reasoning output arrived in the active turn, indicating any earlier `in_progress` tool
     * call has already returned control to the model. A `session/load` replay reports none.
     */
    onAssistantProgress?: () => void;
    /**
     * A `usage_update`: how many tokens the conversation's context holds (`used`) out of its window (`size`). A
     * `session/load` replay reports it too, so the reopened Chat shows the context it resumed with.
     */
    onContextUsage?: (used: number, size: number) => void;
    /**
     * A `current_mode_update` outside a replay: the agent switched its session mode, on request or on its own.
     */
    onModeChanged?: (modeId: string) => void;
    /**
     * Slash commands delivered by a live `available_commands_update`, or retained through a completed `session/load`
     * replay. Discarded if replay fails.
     */
    onCommands?: (commands: readonly AgentChatCommand[]) => void;
    /**
     * A live `session_info_update` carried a non-empty title, so the host can refresh provider metadata promptly. A
     * `session/load` replay reports none.
     */
    onSessionInfoTitle?: () => void;
}

function isTokenCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function stopReasonStatus(stopReason: unknown): AgentChatTurn['status'] {
    if (stopReason === 'cancelled') return 'interrupted';
    if (stopReason === 'refusal') return 'failed';
    return 'completed';
}

/**
 * Translates one ACP session's updates into projection operations: streamed text, merged tool calls, the plan, and
 * slash commands. During a `session/load` it folds the replayed history instead of applying it.
 */
export class AcpUpdates {
    private readonly toolCalls = new Map<string, AcpToolCall & { turnId?: string }>();

    private readonly declined = new Set<string>();

    private streaming: StreamingText | undefined;

    private replay: AcpReplay | undefined;

    private itemCount = 0;

    private lastReplayEndedWithCompaction = false;

    private lastSessionInfoTitle: string | undefined;

    /**
     * When the frame being handled was originally emitted, from its `_meta.agentTimestampMs`.
     */
    private eventTime: number | undefined;

    constructor(private readonly host: AcpUpdatesHost) {}

    private emit(operations: AgentChatPatchOperation[]): void {
        if (operations.length === 0) return;
        if (this.replay) foldAcpReplay(this.replay, operations, this.eventTime);
        else this.host.apply(operations);
    }

    /**
     * The turn new items belong to: the running turn live, or the turn being replayed.
     */
    private mapCommands(available: unknown): AgentChatCommand[] {
        return this.host.commands
            ? this.host.commands(available)
            : acpCommands(available, { ...(this.host.nativeGoal && { nativeGoal: true }) });
    }

    private currentTurnId(): string | undefined {
        return this.replay ? this.replay.turns.at(-1)?.id : this.host.activeTurnId();
    }

    private appendStreaming(type: StreamingText['type'], delta: string): void {
        if (!delta) return;
        if (!this.replay) this.host.onAssistantProgress?.();
        const turnId = this.currentTurnId();
        const current = this.streaming;
        if (current?.type === type && current.turnId === turnId) {
            current.text = clip(current.text + delta, MAX_AGENT_CHAT_TEXT_LENGTH);
            this.emit([
                {
                    op: 'appendText',
                    itemId: current.id,
                    delta: clip(delta, MAX_AGENT_CHAT_TEXT_LENGTH),
                },
            ]);
            return;
        }
        this.closeStreaming();
        const next: StreamingText = {
            id: this.nextItemId(turnId, type === 'agentMessage' ? 'message' : 'thought'),
            type,
            ...(turnId && { turnId }),
            text: clip(delta, MAX_AGENT_CHAT_TEXT_LENGTH),
        };
        this.streaming = next;
        this.emit([
            {
                op: 'upsertItem',
                item: {
                    id: next.id,
                    ...(turnId && { turnId }),
                    type,
                    text: next.text,
                    streaming: true,
                },
            },
        ]);
    }

    /**
     * A replayed user message opens a history turn; agents replay it as one or more chunks.
     */
    private replayUserMessage(
        replay: AcpReplay,
        text: string,
        displayText: string | undefined,
    ): void {
        const last = replay.turns.at(-1);
        if (displayText !== undefined) {
            // A message steered into a running turn replays as its own user message inside that turn, wrapped for the
            // model; the display text is what the user typed (Grok Build's `_meta.displayText`).
            if (!last) return;
            this.closeStreaming();
            const id = this.nextItemId(last.id, 'user');
            replay.items.set(id, {
                id,
                turnId: last.id,
                type: 'userMessage',
                text: clip(displayText, MAX_AGENT_CHAT_TEXT_LENGTH),
                delivery: 'steered',
                ...(this.eventTime !== undefined && { createdAt: this.eventTime }),
            });
            return;
        }
        // A prompt a Chat sent on its own (usage limit reset, network error retry, or `/compact`) opens its turn
        // hidden, as it was live. Checked before joining chunks: after a failed turn, the last item is still that
        // turn's user message.
        const isCompact = isCompactCommand(text);
        const isHidden = isHiddenContinuePrompt(text) || isCompact;
        const lastItem = replay.items.values().toArray().at(-1);
        if (
            !isHidden &&
            last &&
            lastItem?.type === 'userMessage' &&
            lastItem.id === `${last.id}:user`
        ) {
            replay.items.set(lastItem.id, {
                ...lastItem,
                text: clip(lastItem.text + text, MAX_AGENT_CHAT_TEXT_LENGTH),
            });
            return;
        }
        this.closeStreaming();
        finishReplayedCompactionTurn(replay);
        const turnId = `history:${replay.turns.length + 1}`;
        // Closed as interrupted unless the provider marks it finished, so a turn cut off by a crash does not read as done.
        replay.turns.push({ id: turnId, status: 'interrupted' });
        if (isCompact) replay.compactionTurns.set(turnId, this.eventTime);
        if (isHidden) return;
        replay.items.set(`${turnId}:user`, {
            id: `${turnId}:user`,
            turnId,
            type: 'userMessage',
            text: clip(text, MAX_AGENT_CHAT_TEXT_LENGTH),
            ...(this.eventTime !== undefined && { createdAt: this.eventTime }),
        });
    }

    /**
     * A replayed image block in `user_message_chunk` records an image placeholder on the current turn's user message,
     * or opens a new history turn when the image arrives ahead of (or without) text.
     */
    private replayUserImage(replay: AcpReplay): void {
        const last = replay.turns.at(-1);
        const lastItem = replay.items.values().toArray().at(-1);
        if (last && lastItem?.type === 'userMessage' && lastItem.id === `${last.id}:user`) {
            replay.items.set(lastItem.id, {
                ...lastItem,
                images: [...(lastItem.images ?? []), {}],
            });
            return;
        }
        this.closeStreaming();
        finishReplayedCompactionTurn(replay);
        const turnId = `history:${replay.turns.length + 1}`;
        replay.turns.push({ id: turnId, status: 'interrupted' });
        replay.items.set(`${turnId}:user`, {
            id: `${turnId}:user`,
            turnId,
            type: 'userMessage',
            text: '',
            images: [{}],
            ...(this.eventTime !== undefined && { createdAt: this.eventTime }),
        });
    }

    /**
     * Records when the next frame was originally emitted, for an agent that stamps its frames (Grok Build's
     * `_meta.agentTimestampMs`). A replayed frame keeps its original time, so a replayed item is dated by the frame
     * that first created it (#1657). Live items are stamped by the projection instead.
     */
    setEventTime(time: unknown): void {
        this.eventTime =
            typeof time === 'number' && Number.isFinite(time) && time >= 0 ? time : undefined;
    }

    nextItemId(turnId: string | undefined, kind: string): string {
        this.itemCount += 1;
        return clip(`${turnId ?? 'session'}:${kind}${this.itemCount}`, 200);
    }

    /**
     * Ends the streaming text item, so the next delta or a later item does not continue it.
     */
    closeStreaming(): void {
        const current = this.streaming;
        if (!current) return;
        this.streaming = undefined;
        this.emit([
            {
                op: 'upsertItem',
                item: {
                    id: current.id,
                    ...(current.turnId && { turnId: current.turnId }),
                    type: current.type,
                    text: current.text,
                    streaming: false,
                },
            },
        ]);
    }

    /**
     * Forgets the streaming item without closing it; the caller closes every dangling item itself.
     */
    dropStreaming(): void {
        this.streaming = undefined;
    }

    /**
     * Merges a `tool_call`, `tool_call_update`, or a permission request's `toolCall` and re-renders its item. Returns
     * `undefined` for an update without a call id.
     */
    upsertToolCall(update: Json): AcpToolCall | undefined {
        const id = acpToolCallId(update);
        if (!id) return undefined;
        const previous = this.toolCalls.get(id);
        const merged = mergeAcpToolCall(previous, update);
        if (!merged) return undefined;
        const turnId = previous?.turnId ?? this.currentTurnId();
        this.toolCalls.set(merged.id, { ...merged, ...(turnId && { turnId }) });
        const planProjection = this.host.toolCallPlan?.(merged, turnId);
        if (planProjection?.handled) {
            if (!this.replay && planProjection.plan)
                this.emit([{ op: 'state', state: { plan: planProjection.plan } }]);
            return merged;
        }
        this.closeStreaming();
        this.emit([
            {
                op: 'upsertItem',
                item: mapAcpToolCall(
                    merged,
                    turnId,
                    this.declined.has(merged.id),
                    this.host.presentation,
                ),
            },
        ]);
        if (!this.replay) this.host.onToolCall?.(merged, this.declined.has(merged.id));
        return merged;
    }

    /**
     * Resolves a `session/request_permission`'s `toolCall` payload: keeps forwarded child calls out of the parent
     * timeline while still returning a merged `AcpToolCall` so the permission card reaches the user.
     */
    resolvePermissionToolCall(toolCall: Json): AcpToolCall | undefined {
        const id = acpToolCallId(toolCall);
        if (id && this.host.shouldIgnoreToolCallId?.(id, this.host.sessionId?.()))
            return mergeAcpToolCall(undefined, toolCall);
        return this.upsertToolCall(toolCall);
    }

    /**
     * Marks a tool call the user declined, now and in its later updates.
     */
    decline(toolCallId: string): void {
        this.declined.add(toolCallId);
        const call = this.toolCalls.get(toolCallId);
        if (call)
            this.emit([
                {
                    op: 'upsertItem',
                    item: mapAcpToolCall(call, call.turnId, true, this.host.presentation),
                },
            ]);
    }

    onSessionUpdate(update: Json): void {
        const content = isRecord(update.content) ? update.content : undefined;
        const text =
            content?.type === 'text' && typeof content.text === 'string' ? content.text : '';
        switch (update.sessionUpdate) {
            case 'agent_message_chunk': {
                this.appendStreaming('agentMessage', text);
                return;
            }
            case 'agent_thought_chunk': {
                this.appendStreaming('reasoning', text);
                return;
            }
            case 'user_message_chunk': {
                // Live user messages are Caxri's own echo; only a replayed one carries history.
                if (!this.replay) return;
                if (text)
                    this.replayUserMessage(this.replay, text, this.host.displayText?.(content));
                else if (content?.type === 'image') this.replayUserImage(this.replay);
                return;
            }
            case 'tool_call':
            case 'tool_call_update': {
                const id = acpToolCallId(update);
                if (id && this.host.shouldIgnoreToolCallId?.(id, this.host.sessionId?.())) return;
                this.upsertToolCall(update);
                return;
            }
            case 'plan': {
                if (this.replay) return; // A replayed plan is stale; only the running turn shows one.
                this.emit([
                    { op: 'state', state: { plan: mapAcpPlan(update, this.currentTurnId()) } },
                ]);
                return;
            }
            case 'available_commands_update': {
                const commands = this.mapCommands(update.availableCommands);
                if (this.replay) {
                    this.replay.commands = commands;
                    return;
                }
                this.emit([{ op: 'state', state: { commands } }]);
                this.host.onCommands?.(commands);
                return;
            }
            case 'config_option_update': {
                const state = this.host.configState?.(update.configOptions);
                if (state && !this.replay) this.emit([{ op: 'state', state }]);
                return;
            }
            case 'usage_update': {
                const { used, size } = update;
                if (isTokenCount(used) && isTokenCount(size) && size > 0)
                    this.host.onContextUsage?.(used, size);
                return;
            }
            case 'current_mode_update': {
                const modeId =
                    typeof update.currentModeId === 'string' ? update.currentModeId : undefined;
                if (modeId && !this.replay) this.host.onModeChanged?.(modeId);
                return;
            }
            case 'session_info_update': {
                const title = typeof update.title === 'string' ? update.title.trim() : '';
                if (title && !this.replay && title !== this.lastSessionInfoTitle) {
                    this.lastSessionInfoTitle = title;
                    this.host.onSessionInfoTitle?.();
                }
                return;
            }
            default: {
                // Other non-content updates are ignored.
            }
        }
    }

    /**
     * Whether a `session/load` replay is being folded.
     */
    get isReplaying(): boolean {
        return this.replay !== undefined;
    }

    /**
     * Whether the most recently completed `session/load` replay ended with a completed compaction turn.
     */
    get endedWithCompaction(): boolean {
        return this.lastReplayEndedWithCompaction;
    }

    /**
     * The replayed turn the latest frames belong to, for a provider extension that reports how it ended.
     */
    replayedTurn(): AgentChatTurn | undefined {
        return this.replay?.turns.at(-1);
    }

    /**
     * A replayed item by id, for a provider extension that annotates it.
     */
    replayedItem(id: string): AgentChatItem | undefined {
        return this.replay?.items.get(id);
    }

    /**
     * Replaces a replayed item, for a provider extension that annotates it.
     */
    setReplayedItem(item: AgentChatItem): void {
        this.replay?.items.set(item.id, item);
    }

    /**
     * Applies a Chat state change outside a replay, for a provider extension that reports one.
     */
    applyState(state: Partial<AgentChatSnapshot>): void {
        if (!this.replay) this.emit([{ op: 'state', state }]);
    }

    /**
     * Starts folding updates as replayed history instead of applying them.
     */
    beginReplay(): void {
        this.lastReplayEndedWithCompaction = false;
        this.replay = createAcpReplay();
    }

    /**
     * Stops folding. With `isComplete`, returns the operations that replace the projection with the replayed history.
     * `settledTurns` is the status every turn the provider did not mark finished gets; an agent that replays no turn
     * ends would otherwise show every past turn as interrupted.
     */
    endReplay(
        isComplete: boolean,
        settledTurns: AgentChatTurn['status'] = 'interrupted',
    ): AgentChatPatchOperation[] {
        const replay = this.replay;
        if (isComplete) {
            this.closeStreaming();
            if (replay) finishReplayedCompactionTurn(replay);
        }
        this.replay = undefined;
        this.streaming = undefined;
        if (!isComplete || !replay) {
            this.lastReplayEndedWithCompaction = false;
            return [];
        }
        // Emit replayed commands now rather than bundling them into `operations`: `loadAcpSession` awaits
        // `annotateReplay` before applying `operations`, so a bundled list could overwrite a newer live
        // `available_commands_update`. `reset` preserves `snapshot.commands`.
        if (replay.commands !== undefined) {
            this.emit([{ op: 'state', state: { commands: replay.commands } }]);
            this.host.onCommands?.(replay.commands);
        }
        const finalized = finalizeAcpReplay(replay, settledTurns, this.host);
        this.lastReplayEndedWithCompaction = finalized.endedWithCompaction;
        return finalized.operations;
    }
}
