import type {
    AgentChatMessageInput,
    AgentChatModelChange,
    AgentChatPermission,
    AgentChatPermissionMode,
    AgentChatSnapshot,
    AgentChatTurn,
} from '@caxri/protocol';
import { CaxriError } from '@caxri/protocol';

import type { AntigravityConversationCut } from '../../../agents';
import {
    copyAntigravityConversation,
    readAntigravityLatestGenerationUsage,
    readAntigravityUsage,
} from '../../../agents';
import { clip, isRecord, stringField } from '../../chat-items';
import { chatPermissionState, supportedChatPermission } from '../../chat-permissions';
import type {
    AgentChatDriver,
    AgentChatSessionHost,
    ChatFork,
    ChatForkTarget,
    ChatResumePoint,
    ChatRewindTarget,
    ChatTaskHistory,
} from '../../chat-provider';
import { AgentChatStartError } from '../../chat-provider';
import type { AutoContinueReason } from '../../continuation/transient-network-error';
import { autoContinuePrompt } from '../../continuation/transient-network-error';
import type { JsonRpcConnection, JsonRpcServerRequest } from '../../json-rpc-connection';
import { JsonRpcRequestError } from '../../json-rpc-connection';
import { antigravityChatSettings } from '../../launch-settings';
import type { AcpActiveTurn } from '../acp/dialect';
import type { AcpToolCall } from '../acp/items';
import { AcpChatSession, TURN_REQUEST_TIMEOUT_MS } from '../acp/session';
import { refinedUsageLimitOperations } from '../acp/turn-operations';
import {
    antigravityCommands,
    antigravityConfigState,
    antigravityInBandError,
    antigravityMode,
    antigravityModels,
    antigravityPermission,
    antigravityProposedPlan,
    antigravitySystemPromptMeta,
    antigravityUsage,
    antigravityUsageLimitError,
    extractAntigravityModelEfforts,
    isAntigravityNoOpCompaction,
    isAntigravityUnknownModelIdError,
} from './items';
import {
    antigravityFallbackModel,
    AntigravityPlanLimits,
    antigravityUsageLimit,
} from './plan-limits';
import { antigravityQuestions, mapAntigravityQuestion } from './questions';
import { annotateAntigravityReplayImages } from './replay-images';
import { readAntigravityStandingPlanLimits } from './standing-plan-limits';
import { AntigravityTasks, resolveAntigravityBrainDirectory } from './tasks';
import {
    antigravityToolCallPlan,
    antigravityToolPresentation,
    isAntigravityBackgroundTaskCall,
    isAntigravityChildToolCallId,
} from './tools';

/**
 * One live `agy acp` process: standard ACP with the model and its thinking level as config options, and session modes
 * for the permission level and plan mode, switched in place. Full access is the `--dangerously-skip-permissions` launch
 * flag, so a switch into or out of it restarts the process. A message sent mid-turn is a new `session/prompt`, which
 * `agy acp` takes as steering. `agy acp` picks the conversation's id in `session/new` and cannot cut or copy a
 * conversation, so rewind and fork copy its database (`copyAntigravityConversation`). See `docs/antigravity.md`.
 */
class AntigravityChatSession extends AcpChatSession {
    private readonly planLimits: AntigravityPlanLimits;

    private readonly tasks: AntigravityTasks;

    /**
     * The permission level the process launched with; only crossing full access needs a restart.
     */
    private launchedPermission: AgentChatPermissionMode | undefined;

    private launchedPlanMode = false;

    /**
     * The latest `usage_update`, which the turn's usage reports in place of the prompt result's token total.
     */
    private context: { used: number; size: number } | undefined;

    /**
     * The `_meta` that appends Caxri's instructions to `agy`'s system prompt, set once `initialize` advertised it.
     */
    private sessionMeta: Record<string, unknown> | undefined;

    /**
     * Bounds automatic recovery for a degraded `agy acp` process with a partial model list to one recycle per session.
     */
    private hasRecycledForStaleModel = false;

    /**
     * Bounds automatic retry when `agy acp` opens with an empty model catalog to one idle recycle per session.
     */
    private hasRetriedEmptyModels = false;

    /**
     * Tracks whether the most recent `session/new` or `session/load` result reported a model or model list, avoiding
     * false negatives from a persisted `snapshot.model` when a resumed or restarted Chat opens empty.
     */
    private openedHasModels = false;

    /**
     * Per-model thinking levels parsed from `session/new` or `session/load`'s `models.availableModels`, so models that
     * support different effort sets keep their own levels regardless of which model is currently active.
     */
    private modelEfforts: ReadonlyMap<string, readonly string[]> | undefined;

    constructor(options: AgentChatSessionHost) {
        super(
            options,
            {
                provider: 'antigravity',
                label: 'Antigravity',
                presentation: antigravityToolPresentation,
                questions: antigravityQuestions,
                // Without it, `agy` never sends its `ask_question` questions (agy 1.5.16), and the turn ends unanswered.
                clientCapabilities: { elicitation: { form: {} } },
                configState: antigravityConfigState,
                // `agy acp` replays no turn ends, so every replayed turn finished.
                settledReplayTurns: 'completed',
                images: true,
                // A superseding `session/prompt` is sent at once and carries on as the running turn, never queued.
                exactTurnSteer: true,
                proposedPlan: antigravityProposedPlan,
                usageLimitError: (message) => antigravityUsageLimitError(message),
                // A command `agy` started as a daemon (`IsDaemon`) or explicitly moved into its background task
                // manager runs asynchronously; a foreground one is still the turn's work.
                shouldHoldTurn: (call) =>
                    call.kind === 'execute' &&
                    call.rawInput.IsDaemon !== true &&
                    !isAntigravityBackgroundTaskCall(call),
                // `agy acp` opened full model access to third-party ACP clients in 1.5.1 (1.5.0 allowlisted editors).
                minimumVersion: '1.5.1',
                // `agy` runs `/goal <objective>` natively for that single prompt turn without ACP goal events.
                nativeGoal: true,
                commands: antigravityCommands,
                // `agy` 1.5.21+ relays child subagent/workflow tool calls onto the root ACP stream; drop them here
                // since `AntigravityTasks` projects child work separately.
                shouldIgnoreToolCallId: isAntigravityChildToolCallId,
                // `agy acp` updates checklists via `update_steps` tool calls instead of ACP `plan` updates.
                toolCallPlan: antigravityToolCallPlan,
                // `agy` emits a pre-compaction `usage_update` during `/compact`; suppress and clear it on finish,
                // unless `agy` reported "Nothing to compact".
                compactionUsageIsStale: true,
                isNoOpCompaction: isAntigravityNoOpCompaction,
                // `agy acp` frames some fatal turn errors as `\n⚠ <error>\n` chunks with `end_turn`.
                inBandTurnError: antigravityInBandError,
                // `agy acp`'s `session/load` replays only text chunks for user messages; restore image placeholders
                // from the conversation database so `[Image #N]` pills and thumbnails resolve via `agentChat.readImage`.
                annotateReplay: (operations, sessionId) =>
                    annotateAntigravityReplayImages(
                        options.agentEnvironment,
                        sessionId,
                        operations,
                    ),
            },
            options.agentSessionId,
        );
        this.planLimits = new AntigravityPlanLimits(
            () =>
                readAntigravityUsage({
                    executable: options.executable,
                    cwd: options.cwd,
                    env: options.environment,
                }),
            Date.now,
            (reading) => options.observePlanLimits?.(reading),
        );
        const { args } = antigravityChatSettings(options.launch);
        this.tasks = new AntigravityTasks({
            host: options,
            brainDirectory: resolveAntigravityBrainDirectory({
                args,
                environment: options.environment,
                ...(options.agentEnvironment?.homeDirectory && {
                    homeDirectory: options.agentEnvironment.homeDirectory,
                }),
            }),
            onReleaseTurnHold: (callId) => this.releaseHeldToolCall(callId),
        });
    }

    /**
     * Sets one of `agy acp`'s config options, whose ids are `model` and `thought_level`.
     */
    private async setConfig(
        configId: 'model' | 'thought_level',
        value: string,
        failure: string,
    ): Promise<void> {
        const send = () =>
            this.requireConnection().request(
                'session/set_config_option',
                { sessionId: this.requireSessionId(), configId, value },
                TURN_REQUEST_TIMEOUT_MS,
            );
        let result: unknown;
        try {
            result = await send();
        } catch (error) {
            if (!(error instanceof JsonRpcRequestError)) throw error;
            const detail =
                (isRecord(error.data) ? stringField(error.data.details) : undefined) ??
                error.message;
            if (
                configId === 'model' &&
                !this.activeTurn &&
                !this.hasRecycledForStaleModel &&
                isAntigravityUnknownModelIdError(detail, value)
            ) {
                this.hasRecycledForStaleModel = true;
                await this.recycleIdleProcess();
                try {
                    result = await send();
                } catch (retryError) {
                    if (!(retryError instanceof JsonRpcRequestError)) throw retryError;
                    throw new CaxriError('UNAVAILABLE', failure);
                }
            } else {
                throw new CaxriError('UNAVAILABLE', failure);
            }
        }
        const state = antigravityConfigState(
            isRecord(result) ? result.configOptions : undefined,
            this.modelEfforts,
        );
        this.options.apply([
            {
                op: 'state',
                state:
                    configId === 'model' ? { model: value, ...state } : { effort: value, ...state },
            },
        ]);
    }

    /**
     * Puts the conversation into the session mode `permission` names.
     */
    private async setMode(permission: AgentChatPermission): Promise<void> {
        try {
            await this.requireConnection().request(
                'session/set_mode',
                { sessionId: this.requireSessionId(), modeId: antigravityMode(permission) },
                TURN_REQUEST_TIMEOUT_MS,
            );
        } catch (error) {
            if (!(error instanceof JsonRpcRequestError)) throw error;
            throw new CaxriError('UNAVAILABLE', 'Antigravity could not switch its permission mode');
        }
    }

    /**
     * Copies the bound conversation, ending just before `target` when given (see `copyAntigravityConversation`). The
     * cut is checked against every user message the Chat shows from `target` on, steered ones included, since `agy`
     * records each as its own prompt.
     */
    private copy(target: ChatForkTarget | undefined) {
        const { agentEnvironment } = this.options;
        if (!agentEnvironment)
            throw new CaxriError('CONFLICT', 'This Antigravity conversation has no record to copy');
        // The live conversation, which a Chat's first turn picks after the session was created.
        const agentSessionId = this.requireSessionId();
        let cut: AntigravityConversationCut | undefined;
        if (target) {
            const { items } = this.options.read();
            const start = items.findIndex((item) => item.id === target.itemId);
            if (start === -1)
                throw new CaxriError('NOT_FOUND', 'That message is no longer in this Chat');
            cut = {
                userTexts: items
                    .slice(start)
                    .flatMap((item) => (item.type === 'userMessage' ? [item.text] : [])),
            };
        }
        return copyAntigravityConversation(agentEnvironment, agentSessionId, cut);
    }

    private readUsage(result: unknown, respondedAt: number | null = Date.now()) {
        const generation =
            this.options.agentEnvironment && this.sessionId
                ? readAntigravityLatestGenerationUsage(
                      this.options.agentEnvironment,
                      this.sessionId,
                  )
                : undefined;
        return antigravityUsage(
            result,
            this.context,
            respondedAt,
            this.options.environment.AGY_CLI_AUTO_COMPACT_OVERRIDE,
            generation,
        );
    }

    protected launchArguments(): {
        args: string[];
        permissionMode: AgentChatPermissionMode | undefined;
        planMode: boolean;
    } {
        const { args, isAutonomous } = antigravityChatSettings(this.options.launch);
        const chosen = supportedChatPermission('antigravity', this.options.permission);
        // Before session modes, a Chat without a chosen level edited without asking; it keeps doing so.
        const permissionMode =
            chosen.permissionMode ?? (isAutonomous ? 'fullAccess' : 'acceptEdits');
        this.launchedPermission = permissionMode;
        this.launchedPlanMode = chosen.planMode;
        return {
            args: [
                'acp',
                ...(permissionMode === 'fullAccess' ? ['--dangerously-skip-permissions'] : []),
                ...args,
            ],
            permissionMode,
            planMode: chosen.planMode,
        };
    }

    /**
     * `agy acp` remembers each conversation's mode, and a new one starts in `default`, so the mode the Chat's
     * permission names is set on every open.
     */
    protected async onOpened(outcome: 'resumed' | 'started'): Promise<void> {
        // When `agy acp` fails to fetch its model catalog during `session/new` or `session/load` (for example during
        // a brief network outage), it still answers with empty `configOptions`, leaving the session unable to run any
        // prompt (`plan model not specified`). Recycle the idle process once before failing startup.
        if (!this.openedHasModels) {
            if (!this.hasRetriedEmptyModels && !this.activeTurn) {
                this.hasRetriedEmptyModels = true;
                await this.recycleIdleProcess();
                return;
            }
            throw new AgentChatStartError(
                'handshake_failed',
                'Antigravity did not load any models; check your network connection and sign-in status, then retry.',
            );
        }
        await this.setMode({
            ...(this.launchedPermission && { permissionMode: this.launchedPermission }),
            planMode: this.launchedPlanMode,
        });
        this.tasks.start(this.requireSessionId(), outcome === 'resumed');
    }

    protected onToolCall(call: AcpToolCall): void {
        this.tasks.onToolCall(call, this.activeTurn?.id);
        // A running turn reads the quota at most once per reuse window, so the 5-hour guard can stop it at its next
        // tool call once its model group reaches the guard, before `agy` refuses the group (issue #4339).
        void this.planLimits.read().catch(() => {});
    }

    protected onAssistantProgress(): void {
        this.tasks.onAssistantProgress();
    }

    protected backgroundedTurnItems(
        turnId: string,
        status: AgentChatTurn['status'],
    ): ReadonlySet<string> {
        return this.tasks.onTurnFinished(turnId, status);
    }

    protected onSessionEnded(): void {
        this.tasks.close();
    }

    override readTaskHistory(taskId: string): Promise<ChatTaskHistory | undefined> {
        return this.tasks.readTaskHistory(taskId);
    }

    refreshTasks(): Promise<void> {
        return this.tasks.pollNow();
    }

    protected onInitialized(initialized: Record<string, unknown>): void {
        this.sessionMeta = antigravitySystemPromptMeta(initialized, this.options.instructions);
    }

    protected sessionParameters(): Record<string, unknown> {
        const parameters = super.sessionParameters();
        return this.sessionMeta ? { ...parameters, _meta: this.sessionMeta } : parameters;
    }

    protected override configState(configOptions: unknown): Partial<AgentChatSnapshot> {
        return antigravityConfigState(configOptions, this.modelEfforts);
    }

    protected openingState(opened: unknown): Partial<AgentChatSnapshot> {
        const extracted = extractAntigravityModelEfforts(opened);
        if (extracted.size > 0) this.modelEfforts = extracted;
        const configOptions = isRecord(opened) ? opened.configOptions : undefined;
        const config = antigravityConfigState(configOptions, this.modelEfforts);
        const models = antigravityModels(configOptions, this.modelEfforts);
        this.openedHasModels = Boolean(config.model) || models.length > 0;
        // `session/load` replays `usage_update` without a timestamp; leave `lastResponseAt` unset so resuming an old
        // conversation does not look like a warm cache and trigger idle compaction or an away recap.
        const usage = this.context && this.readUsage(undefined, null);
        return {
            ...config,
            models,
            ...(usage && { usage }),
        };
    }

    protected usage(result: unknown): AgentChatSnapshot['usage'] {
        return this.readUsage(result);
    }

    protected onContextUsage(used: number, size: number): void {
        // `agy` emits a pre-compaction summarization `usage_update` while `/compact` runs; keep it from sticking.
        if (this.activeTurn?.isCompaction) return;
        this.context = { used, size };
        if (this.updates.isReplaying) return;
        // Only a live turn establishes a new response time; an out-of-band update while idle keeps whatever timestamp
        // the Chat already had (or leaves it unset after a replay).
        const respondedAt = this.activeTurn
            ? Date.now()
            : (this.options.read().usage?.lastResponseAt ?? null);
        const usage = this.readUsage(undefined, respondedAt);
        if (usage) this.updates.applyState({ usage });
    }

    protected onCompactionFinished(): void {
        this.context = undefined;
    }

    /**
     * Follows a mode `agy acp` reports, including one it switched to on its own, and saves it as the Chat's choice.
     */
    protected onModeChanged(modeId: string): void {
        const snapshot = this.options.read();
        const current: AgentChatPermission = {
            ...(snapshot.permissionMode && { permissionMode: snapshot.permissionMode }),
            planMode: snapshot.planMode ?? false,
        };
        const next = antigravityPermission(
            modeId,
            current,
            this.launchedPermission === 'fullAccess',
        );
        if (
            !next ||
            (next.permissionMode === current.permissionMode && next.planMode === current.planMode)
        )
            return;
        this.options.apply([
            {
                op: 'state',
                state: chatPermissionState('antigravity', next.permissionMode, next.planMode),
            },
        ]);
        this.options.onPermissionChanged(next);
    }

    protected async onUsageLimit(turnId: string): Promise<void> {
        try {
            const reading = await this.planLimits.read(true);
            const snapshot = this.options.read();
            const usageLimit = antigravityUsageLimit(reading, snapshot.model);
            const switchModel = antigravityFallbackModel(reading, snapshot.model, snapshot.models);
            this.options.apply(
                refinedUsageLimitOperations(snapshot, turnId, {
                    ...usageLimit,
                    ...(switchModel && { switchModel }),
                }),
            );
        } catch {
            // A failed `/usage` read, or a Chat closed meanwhile, leaves the limit without its window.
        }
    }

    /**
     * `agy acp` asks its `ask_question` questions as a form elicitation keyed by the tool call. A form with no question
     * Caxri can show, or another elicitation mode, is declined, so the agent goes on instead of waiting.
     */
    protected onExtensionRequest(
        connection: JsonRpcConnection,
        request: JsonRpcServerRequest,
    ): boolean {
        if (request.method !== 'elicitation/create') return false;
        const parameters = request.params;
        const key = clip(stringField(parameters.toolCallId) ?? `question:${request.id}`, 200);
        const schema = parameters.requestedSchema;
        if (
            parameters.mode !== 'form' ||
            mapAntigravityQuestion(key, schema).questions.length === 0
        ) {
            this.options.onProtocolRejected('unsupportedRequest', request.method);
            connection.respond(request.id, { action: 'decline' });
            return true;
        }
        this.requests.askQuestion(connection, request.id, key, schema, this.activeTurn?.id);
        return true;
    }

    protected steer(
        connection: JsonRpcConnection,
        turn: AcpActiveTurn,
        message: Omit<AgentChatMessageInput, 'delivery'>,
    ): Promise<'steered'> {
        return Promise.resolve(this.supersedePrompt(connection, turn, message));
    }

    /**
     * Switches the session mode in place; crossing full access, a launch flag, needs a restart instead.
     */
    async setPermission(permission: AgentChatPermission): Promise<void | 'restartRequired'> {
        const isFullAccess = permission.permissionMode === 'fullAccess';
        if (isFullAccess !== (this.launchedPermission === 'fullAccess')) return 'restartRequired';
        await this.setMode(permission);
        this.options.apply([
            {
                op: 'state',
                state: chatPermissionState(
                    'antigravity',
                    permission.permissionMode,
                    permission.planMode,
                ),
            },
        ]);
    }

    readPlanLimits() {
        return this.planLimits.read();
    }

    /**
     * Continues once a used-up quota resets, as a Claude Chat does: `agy acp` cannot start a turn without input, so it
     * takes a hidden prompt telling it to pick up where it stopped.
     */
    continueAfterUsageLimit(reason: AutoContinueReason = 'usageLimit'): Promise<void> {
        this.prompt(autoContinuePrompt(reason), false, {}, [], true);
        return Promise.resolve();
    }

    async configure({ model, effort }: AgentChatModelChange): Promise<void> {
        const previousModel = this.options.read().model;
        const shouldRollbackModel = Boolean(
            model && effort && previousModel && previousModel !== model.id,
        );
        if (model)
            await this.setConfig('model', model.id, `Antigravity could not switch to ${model.id}`);
        if (effort) {
            try {
                await this.setConfig(
                    'thought_level',
                    effort,
                    `Antigravity could not use ${effort} thinking`,
                );
            } catch (error) {
                if (shouldRollbackModel && previousModel) {
                    try {
                        await this.setConfig(
                            'model',
                            previousModel,
                            `Antigravity could not restore ${previousModel}`,
                        );
                    } catch {
                        // Best-effort rollback; surface the original thinking-level failure.
                    }
                }
                throw error;
            }
        }
    }

    /**
     * `agy acp` cannot cut a conversation, so the kept turns are copied into a new one the Chat switches to, and the
     * original stays whole (an earlier version keeps the replaced turns, as for every provider).
     */
    async rewind(target: ChatRewindTarget): Promise<ChatResumePoint> {
        const copied = await this.copy(target);
        return copied.kind === 'empty'
            ? { kind: 'fresh' }
            : { kind: 'switchTo', agentSessionId: copied.conversationId };
    }

    async fork(target: ChatForkTarget | undefined): Promise<ChatFork> {
        const copied = await this.copy(target);
        // Nothing comes before the message: the new Chat starts a conversation of its own.
        return { agentSessionId: copied.kind === 'empty' ? undefined : copied.conversationId };
    }
}

export const antigravityChatDriver: AgentChatDriver = {
    create: (host) => new AntigravityChatSession(host),
    readStandingPlanLimits: readAntigravityStandingPlanLimits,
};
