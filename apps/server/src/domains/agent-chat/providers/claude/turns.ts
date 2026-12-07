import { randomUUID } from 'node:crypto';

import type { SDKRateLimitInfo, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentChatSnapshot, AgentChatTurn } from '@caxri/protocol';

import { startedTurnOperation } from '../../chat-items';
import type { AgentChatSessionHost } from '../../chat-provider';
import { chatTextDigest, chatTurnFinalMessage } from '../../chat-turn-answer';
import { ClaudeUsageLimitTracker } from '../../continuation/claude-usage-limit';
import { ClaudeGoals } from '../../goals/claude-goals';
import { isClaudeCompactCommand } from './input';
import { claudeContextWindow, finishedClaudeTurn } from './items';
import { claudeRateLimitEvent } from './plan-limits';
import type { ClaudeSteers } from './prompt-queue';
import { isClaudeErrorReply, startClaudeCompacting } from './system-notices';

/**
 * How long a turn's end waits for Claude Code to run a redirect that arrived just after the turn's result. Claude Code
 * starts the next queued send at once, so the wait only bounds a redirect it never runs.
 */
const CLAUDE_REDIRECT_HOLD_MS = 10_000;

/**
 * Whether background work that holds the turn is still running: a subagent or workflow (both listed as `agent`). A
 * background shell never holds it: once only shells remain, the turn's reply is usually the result the user needs to
 * read, and a dev server or watcher may never exit. A shell that later wakes the Agent starts a new turn.
 */
function hasWakingBackgroundWork(snapshot: AgentChatSnapshot): boolean {
    return (snapshot.tasks ?? []).some(
        (task) => task.isBackground && task.status === 'running' && task.kind === 'agent',
    );
}

/**
 * Turn state of one Claude Code Chat. Claude Code has no turn ids: a turn this session starts is identified by the uuid
 * of its user message, and ends with the `result` message once no queued message is left to fold in.
 * `system/session_state_changed` is the authoritative boundary: Claude Code also starts turns on its own (a background
 * task finishing wakes the main thread), which get a synthetic id so the Chat shows them and holds queued input back.
 */
export class ClaudeTurns {
    /**
     * Whether Claude Code reported `running` for the current turn. A turn this session started waits for it, so the
     * `idle` that closes the previous turn, arriving after the next prompt went out, cannot end the new turn.
     */
    private isAcknowledged = false;

    private contextWindowSize: number | undefined;

    /**
     * The completed turn whose finish was reported with background work still running. Its plain finish is reported
     * again once that work drains, unless Claude Code resumes with a new turn first.
     */
    private backgroundTurnId: string | undefined;

    /**
     * The plan limits Claude Code last reported as used up, which a failing turn ran into.
     */
    private readonly usageLimits = new ClaudeUsageLimitTracker();

    /**
     * Callers waiting for the active turn to end (see {@link nextEnd}).
     */
    private endWaiters: Array<() => void> = [];

    /**
     * The end of the active turn, put off while a redirect is held (see {@link deferForRedirect}).
     */
    private redirectHold: NodeJS.Timeout | undefined;

    isInterruptRequested = false;

    count = 0;

    /**
     * The session's `/goal`, which only a turn's end can show was met.
     */
    readonly goals: ClaudeGoals;

    constructor(
        private readonly options: {
            host: AgentChatSessionHost;
            /**
             * Binds the Agent Session on its first turn, and returns its id.
             */
            bindSession: () => string;
            sessionId: () => string;
            /**
             * The steered prompts Claude Code has not taken in, which tell whether a delegating Agent's redirect into
             * the active turn is still held.
             */
            steers: Pick<ClaudeSteers, 'isAwaitingRedirect' | 'releaseAll'>;
            /**
             * Settles requests still pending when a turn ends.
             */
            settleRequests: () => void;
        },
    ) {
        this.goals = new ClaudeGoals(options.host);
    }

    /**
     * Ends the active turn, from its `result` or, when no result closed it, from Claude Code reporting `idle`.
     */
    private end(outcome: 'completed' | 'failed', error: string | undefined): void {
        clearTimeout(this.redirectHold);
        this.redirectHold = undefined;
        const { host } = this.options;
        const snapshot = host.read();
        const id = snapshot.activeTurnId;
        if (!id) return;
        const status: AgentChatTurn['status'] = this.isInterruptRequested ? 'interrupted' : outcome;
        this.isInterruptRequested = false;
        this.options.settleRequests();
        const usageLimit = status === 'failed' ? this.usageLimits.current() : undefined;
        const finished = finishedClaudeTurn(
            host.read(),
            id,
            status,
            // oxlint-disable-next-line typescript/prefer-nullish-coalescing -- an empty error carries no detail either
            error || 'Claude could not finish this turn',
            usageLimit,
        );
        host.apply(finished.operations);
        if (this.contextWindowSize && snapshot.usage)
            host.apply([
                {
                    op: 'state',
                    state: { usage: { ...snapshot.usage, contextWindow: this.contextWindowSize } },
                },
            ]);
        host.onTurnFinished(status, finished.durationMs, id);
        const waiters = this.endWaiters;
        this.endWaiters = [];
        for (const resolve of waiters) resolve();
        const agentSessionId = this.options.sessionId();
        const isWaitingOnBackground =
            status === 'completed' && hasWakingBackgroundWork(host.read());
        this.backgroundTurnId = isWaitingOnBackground ? id : undefined;
        this.goals.onTurnEnded(
            { id, status, startedAt: snapshot.turns.find((turn) => turn.id === id)?.startedAt },
            isWaitingOnBackground,
        );
        const answer = status === 'completed' ? chatTurnFinalMessage(host.read(), id) : undefined;
        host.lifecycle(
            status === 'failed'
                ? {
                      phase: 'turnFailed',
                      agentSessionId,
                      agentTurnId: id,
                      // A used-up plan limit is the lifecycle's `quota_exhausted` failure, which `billing_error` maps to.
                      agentFailure: usageLimit ? 'billing_error' : 'provider_failed',
                  }
                : {
                      phase: 'turnFinished',
                      agentSessionId,
                      agentTurnId: id,
                      ...(answer && { agentResponseDigest: chatTextDigest(answer.text) }),
                      // `onTasksChanged` sends the plain finish once the task list drains, so no stale window applies.
                      ...(isWaitingOnBackground && {
                          agentBackgroundWork: true as const,
                          agentBackgroundDrainReported: true as const,
                      }),
                  },
        );
    }

    /**
     * Puts off the active turn's end while a delegating Agent's redirect is held. The redirect reached Claude Code
     * after it produced this result, so it was not counted in `queued_turn_count`, and Claude Code runs it next as a
     * turn of its own: holding the Chat turn open keeps it in the exact turn it was sent to, as a counted queued send
     * is, so the delegated task follows it and answers with what came after it. The first deferred end wins; the hold
     * is bounded in case Claude Code never runs the redirect, and a Stop never waits for it.
     */
    private deferForRedirect(end: () => void): boolean {
        const { steers } = this.options;
        if (this.isInterruptRequested || !steers.isAwaitingRedirect) return false;
        this.redirectHold ??= setTimeout(() => {
            this.redirectHold = undefined;
            // Claude Code took the redirect in meanwhile: the result of the turn it runs ends this one.
            if (!steers.isAwaitingRedirect) return;
            end();
            steers.releaseAll();
        }, CLAUDE_REDIRECT_HOLD_MS).unref();
        return true;
    }

    /**
     * Resolves once the active turn has ended and its finish is in the projection. Never resolves when the process
     * exits first, so a caller bounds the wait.
     */
    nextEnd(): Promise<void> {
        return new Promise((resolve) => this.endWaiters.push(resolve));
    }

    /**
     * One `rate_limit_event`: remembers a used-up window for the turn it fails, and reports the window to the host for
     * the account's weekly usage guard.
     */
    observeRateLimit(info: SDKRateLimitInfo): void {
        this.usageLimits.observe(info);
        const reading = claudeRateLimitEvent({ observedAt: 0, windows: [] }, info, Date.now());
        if (reading) this.options.host.observePlanLimits?.(reading);
    }

    /**
     * Whether an assistant message is Claude Code's reply to a failed request ({@link isClaudeErrorReply}). The error
     * result that follows fails the turn with the same text, so the reply is not shown a second time.
     */
    isErrorReply(message: Record<string, unknown>, error: unknown): boolean {
        return isClaudeErrorReply(message, error);
    }

    get contextWindow(): number | undefined {
        return this.contextWindowSize;
    }

    /**
     * Opens a turn. `prompt` is the exact text of the message that starts it, digested at this moment rather than when
     * it was sent, because a message sent during a turn waits in the Chat's queue until that turn ends. A `/compact`
     * turn shows as compacting from its start (`startClaudeCompacting`).
     */
    begin(
        id: string,
        { isOwnPrompt = false, prompt }: { isOwnPrompt?: boolean; prompt?: string } = {},
    ): void {
        const { host } = this.options;
        const snapshot = host.read();
        const sessionId = this.options.bindSession();
        if (isOwnPrompt) this.isAcknowledged = false;
        this.backgroundTurnId = undefined;
        this.count += 1;
        this.isInterruptRequested = false;
        host.apply([startedTurnOperation(snapshot, id)]);
        host.lifecycle({
            phase: 'turnStarted',
            agentSessionId: sessionId,
            agentTurnId: id,
            ...(prompt !== undefined && { agentPromptDigest: chatTextDigest(prompt) }),
        });
        if (prompt !== undefined && isClaudeCompactCommand(prompt)) startClaudeCompacting(host);
    }

    /**
     * Opens a synthetic turn for model output that arrives while no turn is active: Claude Code started a turn on its
     * own without a `running` state change this session saw (an older CLI, or no `idle` in between).
     */
    ensure(): void {
        if (!this.options.host.read().activeTurnId) this.begin(`auto:${randomUUID()}`);
    }

    finish(result: SDKResultMessage): void {
        const usageWindow = claudeContextWindow(result.modelUsage);
        if (usageWindow) this.contextWindowSize = usageWindow;
        // A message sent during the turn is folded into it; the turn ends with the last result.
        if ((result.queued_turn_count ?? 0) > 0) return;
        const isSuccess = result.subtype === 'success' && !result.is_error;
        const error =
            result.subtype === 'success' ? result.result : result.errors.filter(Boolean).join('\n');
        const end = () => this.end(isSuccess ? 'completed' : 'failed', error);
        if (!this.deferForRedirect(end)) end();
    }

    /**
     * Reports the waiting turn's plain finish once its background work drained while no turn runs. The shared lifecycle
     * path still waits a short resume window, because Claude Code usually starts a turn on its own to report the
     * result.
     */
    onTasksChanged(): void {
        const id = this.backgroundTurnId;
        const snapshot = this.options.host.read();
        if (!id || snapshot.activeTurnId || hasWakingBackgroundWork(snapshot)) return;
        this.backgroundTurnId = undefined;
        this.options.host.lifecycle({
            phase: 'turnFinished',
            agentSessionId: this.options.sessionId(),
            agentTurnId: id,
        });
    }

    onSessionState(state: unknown): void {
        if (state === 'running') {
            this.isAcknowledged = true;
            this.ensure();
            return;
        }
        if (state !== 'idle' || !this.isAcknowledged) return;
        this.isAcknowledged = false;
        const end = () => this.end('completed', undefined);
        if (!this.deferForRedirect(end)) end();
    }
}
