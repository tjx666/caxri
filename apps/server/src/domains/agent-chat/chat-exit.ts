import type { AgentProvider } from '@caxri/protocol';
import type { SingleFlight } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';

import type { ChatDelegationLinks } from './chat-delegation';
import { forwardChatLifecycle, logChatProcessExited } from './chat-launch';
import type { AgentChatExit } from './chat-provider';
import type { ChatState, ChatStates } from './chat-states';
import type { ChatEndpointLease } from './endpoint/lease';
import type { AgentChatServiceOptions } from './service-options';
import { ChatTaskList } from './tasks/task-list';

/**
 * What ending a Chat's provider process needs from the service that owns it.
 */
export interface ChatExitHost {
    options: AgentChatServiceOptions;
    states: ChatStates;
    endpoint: ChatEndpointLease;
    /**
     * `true` while the service shuts down or a start for this Terminal is in flight; that start reports its own closed
     * failure reason, so the exit is not recorded twice.
     */
    isSettling: (terminalId: string) => boolean;
}

/**
 * Records a provider process exit: ends its running turn for Session Activity, retires its endpoint, stops its
 * background tasks, and marks the Terminal stopped (a requested stop) or failed (an unrequested one). An exit from a
 * superseded launch is ignored.
 */
export function handleChatExit(
    { options, states, endpoint, isSettling }: ChatExitHost,
    terminalId: string,
    provider: AgentProvider,
    state: ChatState,
    launchId: string,
    exit: AgentChatExit,
): void {
    const { database } = options;
    logChatProcessExited(options, terminalId, launchId, exit);
    if (state.launchId !== launchId || isSettling(terminalId)) return;
    options.delegation?.retireLaunch(terminalId, launchId);
    /**
     * The projection already marked the running turn interrupted; end it for Session Activity too. A requested stop
     * (Restart, close) ends the turn the way an interrupt does; an unrequested one is a provider failure.
     */
    if (exit.activeTurnId)
        forwardChatLifecycle(options, {
            ...(exit.requested
                ? { phase: 'turnFinished', agentTurnId: exit.activeTurnId }
                : {
                      phase: 'turnFailed',
                      agentTurnId: exit.activeTurnId,
                      agentFailure: 'provider_failed',
                  }),
            launchId,
            provider,
            terminalId,
        });
    state.session = undefined;
    state.launchId = undefined;
    endpoint.retire(terminalId);
    // Background work lives inside the provider process and ended with it.
    new ChatTaskList({
        read: () => state.projection.snapshot,
        apply: (operations) => states.apply(terminalId, operations),
    }).stopAll();
    options.coordinator.endTerminalLaunch(terminalId);
    if (!database.getTerminal(terminalId)) return;
    if (exit.requested) states.recordRequestedStop(terminalId, state);
    else {
        // No detail: the closed reason's own copy already says everything Caxri knows about the exit.
        states.setStatus(terminalId, 'failed', { reason: 'process_exited' });
        database.updateTerminalExitState(terminalId, 'dead');
        database.updateAgentProcessExitState(terminalId, 'dead');
        options.onAgentStateChanged?.(terminalId, 'dead');
    }
    if (
        state.retiring === undefined &&
        !state.projection.snapshot.activeTurnId &&
        state.projection.snapshot.items.length > 0
    )
        states.snapshotCache.flush(terminalId, state.projection.snapshot);
    states.publish(terminalId);
}

/**
 * Ends a start whose Chat began a teardown before its provider spawned. Nothing ran, so this is not a failure: the
 * Terminal records the stop a running provider's requested exit would have.
 */
export function abandonChatStart(
    { options, states, endpoint }: ChatExitHost,
    isShuttingDown: boolean,
    start: { terminalId: string; state: ChatState; launchId: string; startedAt: number },
): void {
    const { coordinator, database, logger } = options;
    const { terminalId, state, launchId, startedAt } = start;
    if (state.launchId === launchId) state.launchId = undefined;
    endpoint.retire(terminalId);
    coordinator.endTerminalLaunch(terminalId);
    logger.write('info', logEventCatalog.agentChat.processStarted, {
        fields: {
            terminalId,
            outcome: 'abandoned',
            reason: state.retiring ?? 'closed',
            durationMs: Date.now() - startedAt,
        },
    });
    // Shutdown stamps durable state through the shared shutdown path.
    if (isShuttingDown || !database.getTerminal(terminalId)) return;
    states.recordRequestedStop(terminalId, state);
    states.publish(terminalId);
}

/**
 * What closing or permanently forgetting a Chat needs from the service that owns it.
 */
export interface ChatCloseHost {
    database: AgentChatServiceOptions['database'];
    delegation: Pick<ChatDelegationLinks, 'forget'>;
    states: ChatStates;
    isLive: (terminalId: string) => boolean;
    stop: (terminalId: string) => Promise<void>;
}

/**
 * Why a Session's live/open Chats are closing: an archive/window close (`closed`), a hand-over to another client
 * (`detached`), or a Server Core stop/update restart (`serverStop`, which keeps persisted usage-limit waits in
 * `app_state` so the next startup can still resume them).
 */
export type ChatCloseSessionReason = 'closed' | 'detached' | 'serverStop';

/**
 * Stops one Chat's provider process. When a start is in flight, closes its current session first so teardown wakes any
 * subprocess open or retry backoff instead of blocking until it times out.
 */
export async function stopChatTerminal(
    states: ChatStates,
    starts: SingleFlight<string, void>,
    terminalId: string,
): Promise<void> {
    const state = states.get(terminalId);
    if (!state) return;
    const start = starts.get(terminalId);
    if (start) {
        if (state.retiring !== undefined) await state.session?.close();
        await Promise.allSettled([start]);
    }
    await state.session?.close();
    state.session = undefined;
}

/**
 * Stops a Chat whose Terminal is being closed, deleted, archived, detached, or switched to a PTY, and forgets its
 * projection. The state retires synchronously, before the stop awaits anything, so input queued behind it rejects.
 */
export async function closeChatTerminal(
    host: ChatCloseHost,
    terminalId: string,
    reason: 'closed' | 'detached' = 'closed',
    options?: { dropRevisionFloor?: boolean; preserveUsageLimitWaits?: boolean },
): Promise<void> {
    const state = host.states.get(terminalId);
    if (state) state.retiring = reason;
    await host.stop(terminalId);
    host.states.forget(terminalId, true, options);
    if (reason === 'closed') host.delegation.forget(terminalId);
}

/**
 * Stops a Session's live/open Chats for an archive (`closed`), a hand-over to another client (`detached`), or a Server
 * Core restart (`serverStop`).
 */
export async function closeChatSession(
    host: ChatCloseHost,
    sessionId: string,
    reason: ChatCloseSessionReason = 'closed',
): Promise<void> {
    const ids = host.database
        .listTerminals(sessionId)
        .filter((terminal) => host.states.has(terminal.id))
        .map((terminal) => terminal.id);
    if (reason === 'closed' || reason === 'serverStop') {
        const shouldPreserveUsageLimitWaits = reason === 'serverStop';
        await Promise.all(
            ids.map((id) =>
                closeChatTerminal(host, id, 'closed', {
                    preserveUsageLimitWaits: shouldPreserveUsageLimitWaits,
                }),
            ),
        );
        return;
    }
    // Each Chat is marked as soon as it stops: a read between its stop and a sibling's would otherwise relaunch it.
    await Promise.all(
        ids
            .filter((id) => host.isLive(id))
            .map(async (id) => {
                await closeChatTerminal(host, id, 'detached');
                host.states.markDetached(id);
            }),
    );
}

/**
 * Stops and forgets every Chat belonging to a Session being deleted, including Chats that already stopped while their
 * Terminal rows remained, so revision floors, waits, retries, and delegation links cannot leak.
 */
export async function forgetChatSession(host: ChatCloseHost, sessionId: string): Promise<void> {
    const ids = host.database.listTerminals(sessionId).map((terminal) => terminal.id);
    for (const id of ids) {
        const state = host.states.get(id);
        if (state) state.retiring = 'closed';
    }
    await Promise.all(
        ids.map((id) => closeChatTerminal(host, id, 'closed', { dropRevisionFloor: true })),
    );
}
