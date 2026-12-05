import type {
    AgentChatImageInput,
    AgentChatMessageInput,
    AgentChatModelChange,
    AgentChatPermissionMode,
    AgentChatResponse,
    AgentChatSnapshot,
    AgentChatTurn,
} from '@caxri/protocol';
import { CaxriError } from '@caxri/protocol';

import {
    endedSessionOperations,
    isRecord,
    slashCommandPrompt,
    startedTurnOperation,
    stringField,
} from '../../chat-items';
import { chatPermissionState } from '../../chat-permissions';
import type {
    AgentChatProviderSession,
    AgentChatSessionHost,
    ChatFork,
    ChatForkTarget,
    ChatInputOptions,
    ChatProcessEnd,
    ChatResumePoint,
    ChatRewindTarget,
    ChatTaskHistory,
} from '../../chat-provider';
import { turnNotSteerableError } from '../../chat-provider';
import { withCacheRewriteEstimate } from '../../chat-usage';
import type { JsonRpcConnection, JsonRpcServerRequest } from '../../json-rpc-connection';
import { JsonRpcRequestError } from '../../json-rpc-connection';
import { queuedPromptUuid } from '../../queued-prompt-uuid';
import type { AcpActiveTurn, AcpDialect } from './dialect';
import type { AcpToolCall } from './items';
import { trackPrompt } from './prompt-answers';
import { AcpRequestBroker } from './requests';
import { AcpRunningTools } from './running-tools';
import { createAcpConnection, openAcpConversation } from './session-open';
import type { AcpPromptBlock, AcpTurnDetails } from './turn-operations';
import {
    activeGoalOperation,
    finishedTurnEvent,
    finishedTurnOperations,
    isNativeGoalClearCommand,
    nativeGoalObjective,
    promptBlocks,
    proposedPlanItem,
    resolveAcpTurnOutcome,
    startedTurnEvent,
    userMessageItem,
} from './turn-operations';
import { AcpUpdates, stopReasonStatus } from './updates';

export const TURN_REQUEST_TIMEOUT_MS = 30_000;
/**
 * `session/cancel` is a notification; the running prompt answers `cancelled` once the turn stops. A provider that never
 * does is stopped instead so the Chat cannot stay stuck in a running turn.
 */
const INTERRUPT_TIMEOUT_MS = 10_000;

type Json = Record<string, unknown>;

/**
 * One live ACP (Agent Client Protocol) agent process bound to one Chat Terminal. It translates session updates into
 * projection operations and lifecycle events; the owning service persists, broadcasts, and serializes them. A provider
 * subclass supplies its launch arguments, the state it opens with, and its extensions. See `docs/agent-chat.md`.
 *
 * @see https://agentclientprotocol.com/protocol/overview
 */
export abstract class AcpChatSession implements AgentChatProviderSession {
    private isSessionBound: boolean;

    private requested = false;

    private turnCount = 0;

    private rejectedRequests = 0;

    private readonly runningTools: AcpRunningTools;

    protected connection: JsonRpcConnection | undefined;

    /**
     * The conversation's id: preset by an agent that accepts a client-chosen id, otherwise the one `session/new`
     * returned. Undefined only while a new conversation opens.
     */
    protected sessionId: string | undefined;

    protected readonly updates: AcpUpdates;

    protected readonly requests: AcpRequestBroker;

    protected activeTurn: AcpActiveTurn | undefined;

    protected contextWindow: number | undefined;

    constructor(
        protected readonly options: AgentChatSessionHost,
        protected readonly dialect: AcpDialect,
        sessionId: string | undefined,
    ) {
        this.sessionId = sessionId;
        this.isSessionBound = Boolean(options.agentSessionId);
        this.runningTools = new AcpRunningTools(
            (event) => options.lifecycle(event),
            dialect.presentation,
            dialect.shouldHoldTurn,
            (event) => options.onTurnHold?.(event),
        );
        this.updates = new AcpUpdates({
            apply: (operations) => options.apply(operations),
            activeTurnId: () => this.activeTurn?.id,
            presentation: dialect.presentation,
            ...(dialect.nativeGoal && { nativeGoal: true }),
            ...(dialect.displayText && { displayText: dialect.displayText }),
            ...(dialect.configState && { configState: dialect.configState }),
            onToolCall: (call, isDeclined) => {
                this.showProposedPlan(call);
                this.runningTools.observe(call, !isDeclined && this.activeTurn !== undefined);
                this.onToolCall?.(call, isDeclined);
            },
            onContextUsage: (used, size) => this.onContextUsage?.(used, size),
            onModeChanged: (modeId) => this.onModeChanged?.(modeId),
        });
        this.requests = new AcpRequestBroker({
            host: options,
            sessionId: () => this.sessionId ?? '',
            presentation: dialect.presentation,
            ...(dialect.questions && { questions: dialect.questions }),
            onDeclined: (key) => this.updates.decline(key),
        });
    }

    /**
     * Shows the plan a finished plan-mode tool call proposes as a proposed-plan reply, which `agentChat.implementPlan`
     * builds from.
     */
    private showProposedPlan(call: AcpToolCall): void {
        if (call.status !== 'completed' || !this.dialect.proposedPlan) return;
        const turnId = this.activeTurn?.id;
        if (!turnId || this.options.read().planMode !== true) return;
        const plan = this.dialect.proposedPlan(call);
        if (!plan) return;
        this.updates.closeStreaming();
        this.options.apply([{ op: 'upsertItem', item: proposedPlanItem(call.id, turnId, plan) }]);
    }

    private onNotification(method: string, parameters: Json): void {
        const target = stringField(parameters.sessionId);
        if (target && this.sessionId && target !== this.sessionId) return;
        const update = isRecord(parameters.update) ? parameters.update : undefined;
        if (!update) return;
        const meta = isRecord(parameters._meta) ? parameters._meta : undefined;
        this.updates.setEventTime(meta?.agentTimestampMs);
        if (method === 'session/update') this.updates.onSessionUpdate(update);
        else this.onExtensionNotification?.(method, update);
    }

    private onServerRequest(request: JsonRpcServerRequest): void {
        const connection = this.connection;
        if (!connection || this.onExtensionRequest?.(connection, request)) return;
        const isRejected = this.requests.handleServerRequest(
            connection,
            request,
            (toolCall) => this.updates.upsertToolCall(toolCall),
            this.activeTurn?.id,
        );
        if (isRejected) this.rejectedRequests += 1;
    }

    private beginTurn(turnId: string, isCompaction: boolean, prompt: string): void {
        const sessionId = this.requireSessionId();
        if (!this.isSessionBound) {
            this.isSessionBound = true;
            this.options.onSessionBound(sessionId);
            this.options.lifecycle({ phase: 'sessionIdentified', agentSessionId: sessionId });
        }
        this.turnCount += 1;
        const startedAt = Date.now();
        const goalObjective = this.dialect.nativeGoal ? nativeGoalObjective(prompt) : undefined;
        this.activeTurn = {
            id: turnId,
            startedAt,
            isCompaction,
            ...(goalObjective && { goalObjective }),
            prompt: 0,
            onFinished: [],
        };
        const snapshot = this.options.read();
        this.options.apply([
            startedTurnOperation(snapshot, turnId),
            ...(goalObjective ? [activeGoalOperation(goalObjective, startedAt)] : []),
        ]);
        this.options.lifecycle(startedTurnEvent(sessionId, turnId, prompt));
    }

    private finishTurn(
        turnId: string,
        status: AgentChatTurn['status'],
        details: AcpTurnDetails = {},
    ): void {
        const turn = this.activeTurn;
        if (turn?.id !== turnId) return;
        this.activeTurn = undefined;
        this.runningTools.clear('superseded');
        this.updates.closeStreaming();
        const durationMs = Date.now() - turn.startedAt;
        const snapshot = this.options.read();
        const resolved = resolveAcpTurnOutcome(this.dialect, snapshot, turnId, status, details);
        const isCompletedCompaction = resolved.status === 'completed' && turn.isCompaction;
        const isClearUsage = Boolean(isCompletedCompaction && this.dialect.compactionUsageIsStale);
        if (isClearUsage) this.onCompactionFinished?.();
        const reported = isClearUsage ? undefined : this.usage(resolved.details.result);
        const usage = reported && withCacheRewriteEstimate(reported, snapshot.model);
        const end = {
            ...resolved.details,
            turnId,
            status: resolved.status,
            durationMs,
            isCompaction: turn.isCompaction,
            ...(turn.goalObjective && { clearGoal: true }),
            ...(isClearUsage && { clearUsage: true }),
        };
        this.options.apply(finishedTurnOperations(snapshot, { ...end, ...(usage && { usage }) }));
        this.requests.settleTurn(turnId);
        this.options.onTurnFinished(resolved.status, durationMs, turnId);
        this.options.lifecycle(finishedTurnEvent(this.sessionId ?? '', end));
        if (isCompletedCompaction) this.options.lifecycle({ phase: 'compactionFinished' });
        if (resolved.details.usageLimit && !details.usageLimit) void this.onUsageLimit?.(turnId);
        for (const settle of turn.onFinished) settle();
    }

    private async awaitPrompt(
        connection: JsonRpcConnection,
        turnId: string,
        prompt: number,
        blocks: AcpPromptBlock[],
    ): Promise<void> {
        let result: unknown;
        const meta = this.promptMeta?.(turnId);
        const sent = trackPrompt(this.options, turnId, prompt, () => this.activeTurn);
        try {
            result = await connection.request('session/prompt', {
                sessionId: this.sessionId,
                prompt: blocks,
                ...(meta && { _meta: meta }),
            });
        } catch (error) {
            sent.answered(undefined, true);
            // A stopped process already closed the turn through `onEnd`; a provider error fails it visibly.
            if (!(error instanceof JsonRpcRequestError) || !sent.isCurrent()) return;
            const usageLimit = this.dialect.usageLimitError?.(error.message);
            this.finishTurn(turnId, 'failed', { error: error.message, usageLimit });
            if (usageLimit) void this.onUsageLimit?.(turnId);
            return;
        }
        const stopReason = isRecord(result) ? result.stopReason : undefined;
        sent.answered(stopReason, false);
        if (!sent.isCurrent()) return;
        const status = stopReasonStatus(stopReason);
        // A held end still belongs to this prompt only: a message steered in meanwhile carries the turn on.
        this.runningTools.endTurn(status, (stopped) => {
            if (sent.isCurrent()) this.finishTurn(turnId, stopped ?? status, { result });
        });
    }

    private onEnd(end: ChatProcessEnd): void {
        const snapshot = this.options.read();
        const { activeTurnId } = snapshot;
        const turn = this.activeTurn;
        this.activeTurn = undefined;
        this.updates.dropStreaming();
        this.runningTools.clear();
        this.onSessionEnded?.();
        const unanswered = this.requests.drain();
        this.options.apply([
            ...endedSessionOperations(snapshot),
            ...(turn?.goalObjective ? [{ op: 'state' as const, state: { goal: null } }] : []),
        ]);
        this.requests.resolveAttention(unanswered);
        const waiting = turn?.onFinished ?? [];
        for (const settle of waiting) settle();
        const counters = this.connection?.counters;
        this.options.onExit({
            end,
            requested: this.requested,
            ...(activeTurnId && { activeTurnId }),
            turns: this.turnCount,
            serverRequests: counters?.serverRequests ?? 0,
            rejectedRequests: this.rejectedRequests,
            droppedFrames: counters?.droppedFrames ?? 0,
        });
    }

    private async open(): Promise<'resumed' | 'started'> {
        const { args, permissionMode, planMode = false } = this.launchArguments();
        let spawnFailure: ChatProcessEnd | undefined;
        const connection = createAcpConnection(this.dialect, this.options, args, {
            onNotification: (method, parameters) => this.onNotification(method, parameters),
            onServerRequest: (request) => this.onServerRequest(request),
            onEnd: (ended, end) => {
                if (end.reason === 'spawnFailed') spawnFailure = end;
                if (ended !== this.connection) return;
                this.onEnd(end);
            },
        });
        this.connection = connection;
        const { outcome, sessionId, opened } = await openAcpConversation({
            connection,
            dialect: this.dialect,
            host: this.options,
            isSessionBound: this.isSessionBound,
            sessionId: this.sessionId,
            sessionParameters: () => this.sessionParameters(),
            newSessionParameters: () => this.newSessionParameters(),
            onInitialized: (initialized) => this.onInitialized?.(initialized),
            spawnFailure: () => spawnFailure,
            updates: this.updates,
        });
        this.sessionId = sessionId;
        const opening = {
            ...this.openingState(opened),
            ...chatPermissionState(this.dialect.provider, permissionMode, planMode),
        };
        this.options.apply([{ op: 'state', state: opening }]);
        await this.onOpened?.(outcome);
        return outcome;
    }

    /**
     * Replaces an idle ACP child process without tearing down the Chat state, for recovering a freshly started process
     * that received a partial model catalog (`Unknown model ID`).
     */
    protected async recycleIdleProcess(): Promise<void> {
        if (this.activeTurn) return;
        const previous = this.connection;
        this.connection = undefined;
        this.onSessionEnded?.();
        await previous?.close();
        if (!this.isSessionBound) this.sessionId = undefined;
        await this.open();
    }

    /**
     * The `executable` arguments the agent runs with, and the permission level they give it.
     */
    protected abstract launchArguments(): {
        args: string[];
        permissionMode: AgentChatPermissionMode | undefined;
        /**
         * Whether the conversation opens in plan mode; only a dialect with a plan mode sets it.
         */
        planMode?: boolean;
    };

    /**
     * Runs once the conversation is open and its opening state applied, before the first message, such as putting the
     * agent into the session mode the Chat's permission names.
     */
    protected onOpened?(outcome: 'resumed' | 'started'): Promise<void>;
    protected onToolCall?(call: AcpToolCall, isDeclined: boolean): void;
    protected onCompactionFinished?(): void;

    protected onSessionEnded?(): void;

    /**
     * The context a `usage_update` reports; see `AcpUpdatesHost.onContextUsage`.
     */
    protected onContextUsage?(used: number, size: number): void;

    /**
     * The session mode a `current_mode_update` reports; see `AcpUpdatesHost.onModeChanged`.
     */
    protected onModeChanged?(modeId: string): void;

    /**
     * A turn just failed on a used-up limit whose window is unknown so far: a dialect that can read its quota names the
     * window afterwards (`refinedUsageLimitOperations`), so the turn never waits on that reading (issue #4114).
     */
    protected onUsageLimit?(turnId: string): Promise<void>;

    /**
     * Parameters shared by `session/new` and `session/load`.
     */
    protected sessionParameters(): Json {
        return { cwd: this.options.cwd, mcpServers: [] };
    }

    /**
     * Parameters for `session/new`; an agent that adopts a client-chosen id reads it here.
     */
    protected newSessionParameters(): Json {
        return this.sessionParameters();
    }

    /**
     * The `_meta` a `session/prompt` carries, if any.
     */
    protected promptMeta?(turnId: string): Json | undefined;

    /**
     * Applies what the agent's `initialize` result reports, before the conversation opens. Without it, nothing beyond
     * the protocol version is read.
     */
    protected onInitialized?(initialized: Json): void;

    /**
     * The Chat state a `session/new` or `session/load` result reports: the model, its choices, and the effort.
     */
    protected abstract openingState(opened: unknown): Partial<AgentChatSnapshot>;

    /**
     * Context usage from a `session/prompt` result.
     */
    protected abstract usage(result: unknown): AgentChatSnapshot['usage'];

    /**
     * A notification outside `session/update`, such as Grok Build's `_x.ai/session_notification`. Without it, every
     * such notification is ignored: model lists, settings, announcements, and MCP status are process-wide, not
     * conversation content.
     */
    protected onExtensionNotification?(method: string, update: Json): void;

    /**
     * A server request outside `session/request_permission`; returns whether the dialect handled it.
     */
    protected onExtensionRequest?(
        connection: JsonRpcConnection,
        request: JsonRpcServerRequest,
    ): boolean;

    /**
     * Adds a message to the running turn. An agent without it refuses a mid-turn message, so the Chat queues it
     * instead.
     */
    protected steer?(
        connection: JsonRpcConnection,
        turn: AcpActiveTurn,
        message: Omit<AgentChatMessageInput, 'delivery'>,
        options: ChatInputOptions | undefined,
    ): Promise<'steered' | 'turnEnded'>;

    protected requireConnection(): JsonRpcConnection {
        if (!this.connection?.isOpen)
            throw new CaxriError('UNAVAILABLE', `${this.dialect.label} Chat is not running`);
        return this.connection;
    }

    protected requireSessionId(): string {
        if (!this.sessionId)
            throw new CaxriError('UNAVAILABLE', `${this.dialect.label} Chat is not running`);
        return this.sessionId;
    }

    /**
     * Starts a turn with `text`. The prompt request stays open for the whole turn and answers with its stop reason. A
     * hidden prompt (the continuation after a usage limit reset) shows no user message, so the turn reads as the Agent
     * continuing.
     */
    protected prompt(
        text: string,
        isCompaction: boolean,
        options: ChatInputOptions = {},
        images: readonly AgentChatImageInput[] = [],
        isHidden = false,
    ): void {
        const connection = this.requireConnection();
        const turnId = queuedPromptUuid(options.delivery);
        this.beginTurn(turnId, isCompaction, text);
        if (!isHidden)
            this.options.apply([
                {
                    op: 'upsertItem',
                    item: userMessageItem(`${turnId}:user`, turnId, text, images, options.delivery),
                },
            ]);
        void this.awaitPrompt(connection, turnId, 0, promptBlocks(text, images));
    }

    /**
     * Steers the running turn by sending `message` as a new `session/prompt`, for an agent that ends the running
     * request (with `end_turn`) and carries on with the new one, as typing mid-turn does in its own TUI. The earlier
     * request's answer then no longer ends the turn; the new request's does.
     */
    protected supersedePrompt(
        connection: JsonRpcConnection,
        turn: AcpActiveTurn,
        message: Omit<AgentChatMessageInput, 'delivery'>,
    ): 'steered' {
        turn.prompt += 1;
        const images = message.images ?? [];
        this.updates.closeStreaming();
        const id = this.updates.nextItemId(turn.id, 'user');
        this.options.apply([
            {
                op: 'upsertItem',
                item: userMessageItem(id, turn.id, message.text, images, 'steered'),
            },
        ]);
        void this.awaitPrompt(connection, turn.id, turn.prompt, promptBlocks(message.text, images));
        return 'steered';
    }

    get isOpen(): boolean {
        return this.connection?.isOpen ?? false;
    }

    start(): Promise<'resumed' | 'started'> {
        return this.open();
    }

    async send(
        message: Omit<AgentChatMessageInput, 'delivery'>,
        options?: ChatInputOptions,
    ): Promise<void> {
        if (message.images && message.images.length > 0 && !this.dialect.images)
            throw new CaxriError('VALIDATION', `${this.dialect.label} Chat does not accept images`);
        if (options?.exactTurnId !== undefined)
            throw turnNotSteerableError(`${this.dialect.label} cannot steer an exact turn`);
        const connection = this.requireConnection();
        const turn = this.activeTurn;
        // A turn that ended while the message was in flight cannot take it; the message starts the next turn instead.
        // The service queues a message the running turn cannot take, behind that turn.
        if (turn && !this.steer)
            throw turnNotSteerableError(`${this.dialect.label} cannot add to a running turn`);
        if (turn && (await this.steer?.(connection, turn, message, options)) === 'steered') return;
        this.prompt(message.text, false, options, message.images);
    }

    async runCommand(
        name: string,
        arguments_: string | undefined,
        options?: ChatInputOptions,
    ): Promise<void> {
        if (this.dialect.nativeGoal && isNativeGoalClearCommand(name, arguments_)) {
            if (this.activeTurn?.goalObjective) await this.interrupt();
            else this.options.apply([{ op: 'state', state: { goal: null } }]);
            return;
        }
        if (this.activeTurn)
            throw new CaxriError(
                'CONFLICT',
                'Wait for the current turn to finish before running a command',
            );
        this.prompt(slashCommandPrompt(name, arguments_), name === 'compact', options);
    }

    /**
     * ACP Chats project no background tasks, so there is never one to stop.
     */
    stopTask(): Promise<void> {
        return Promise.reject(new CaxriError('CONFLICT', 'This task is no longer running'));
    }

    readTaskHistory(taskId: string): Promise<ChatTaskHistory | undefined> {
        void taskId;
        return Promise.resolve(undefined);
    }

    /**
     * Rewinding needs a provider extension; a dialect without one refuses, and the catalog's `capabilities.chatRewind`
     * keeps the action hidden.
     */
    abstract rewind(target: ChatRewindTarget): Promise<ChatResumePoint | undefined>;

    abstract fork(target: ChatForkTarget | undefined): Promise<ChatFork>;

    async interrupt(): Promise<void> {
        const connection = this.requireConnection();
        const turn = this.activeTurn;
        if (!turn) return;
        const finished = new Promise<boolean>((resolve) => {
            turn.onFinished.push(() => resolve(true));
            setTimeout(() => resolve(false), INTERRUPT_TIMEOUT_MS).unref();
        });
        // ACP requires the client to answer the turn's pending permission requests `cancelled` once it cancels.
        this.requests.cancelTurn(connection, turn.id);
        connection.notify('session/cancel', { sessionId: this.sessionId });
        // A turn held for its running commands has no prompt left to answer the cancel; it ends here.
        this.runningTools.release('interrupted');
        // Only a turn that is still running is stuck; a later Stop or the turn ending on its own settles this one.
        if (!(await finished) && this.activeTurn === turn) await this.close();
    }

    abstract configure(change: AgentChatModelChange): Promise<void>;

    respond(requestId: string, response: AgentChatResponse): void {
        this.requests.respond(this.requireConnection(), requestId, response);
    }

    async close(): Promise<void> {
        this.requested = true;
        await this.connection?.close();
    }
}
