import type { TerminalRecord } from '@caxri/protocol';
import { CaxriError, usageLimitedUntil } from '@caxri/protocol';
import { assertE2EAgentChatInput, readE2EAgentPolicy } from '@caxri/system';

import type { CaxriDatabase } from '../db';
import { isAgentChatCommandListed } from './chat-items';
import type { ChatState, ChatStateDelivery, ChatStates } from './chat-states';

/**
 * Whether a live Chat can be stopped without losing anything the user has not seen: its provider is ready, and no turn,
 * approval, operation, background task, side question, or queued message is pending. `isCompaction` drops the
 * background-task condition for compaction, which summarizes the conversation but leaves the provider and its
 * background tasks running. A Chat bound to an Agent Session resumes it on the next start. A Chat not bound yet has no
 * conversation, so it qualifies only while its read lease holds: any input, including a model switch that only its live
 * provider remembers, ends the lease, and the next start of an untouched Chat is the same fresh provider the user would
 * have had.
 */
function isChatIdleForSuspension(
    state: ChatState | undefined,
    terminal: Pick<TerminalRecord, 'agentSessionId'> | undefined,
    isCompaction = false,
): boolean {
    if (!state || !terminal) return false;
    const snapshot = state.projection.snapshot;
    return (
        state.session?.isOpen === true &&
        state.retiring === undefined &&
        (terminal.agentSessionId !== undefined || state.readLeaseAt !== undefined) &&
        snapshot.status === 'ready' &&
        snapshot.activeTurnId === undefined &&
        snapshot.requests.length === 0 &&
        snapshot.operation === undefined &&
        (isCompaction || !snapshot.tasks?.some((task) => task.status === 'running')) &&
        (snapshot.queue?.length ?? 0) === 0 &&
        (snapshot.queueLength ?? 0) === 0 &&
        !state.sideQuestions
    );
}

/**
 * When the provider's used-up plan limit resets, or `undefined` when a request would go through or the provider cannot
 * tell (no plan-limit read, or the read failed): compaction then goes ahead as before.
 */
async function planLimitedUntil(
    session: {
        readPlanLimits?(): Promise<Parameters<typeof usageLimitedUntil>[0]>;
    },
    model?: string,
): Promise<number | undefined> {
    try {
        return usageLimitedUntil(await session.readPlanLimits?.(), Date.now(), undefined, model);
    } catch {
        return undefined;
    }
}

/**
 * What a Chat's maintenance sweeps need from the service that owns it.
 */
interface ChatIdleMaintenanceHost {
    database: Pick<CaxriDatabase, 'getTerminal' | 'listTerminals'>;
    states: Pick<ChatStates, 'apply' | 'get' | 'assertUsage' | 'snapshotCache'>;
    hasStart(terminalId: string): boolean;
    enqueue(terminalId: string, state: ChatState, deliver: ChatStateDelivery): Promise<void>;
}

/**
 * Idle suspension, the observation lease's reclaim, and batch compaction of Chats, each decided against the Chat's own
 * projection and run on its send chain so input accepted first is delivered first.
 */
export class ChatIdleMaintenance {
    constructor(private readonly host: ChatIdleMaintenanceHost) {}

    /**
     * Whether idle suspension may stop this Chat now; see {@link isChatIdleForSuspension}.
     */
    isSuspendable(terminalId: string): boolean {
        const { database, states } = this.host;
        return (
            !this.host.hasStart(terminalId) &&
            isChatIdleForSuspension(states.get(terminalId), database.getTerminal(terminalId))
        );
    }

    readLeaseAt(terminalId: string): number | undefined {
        return this.host.states.get(terminalId)?.readLeaseAt;
    }

    /**
     * The launch of a bound Chat whose provider is running and idle, or `undefined`. Batch compaction and away recaps
     * read it so they never wake a stopped Chat, interrupt pending work, or act on a Chat with no conversation yet.
     *
     * `isCompaction` ignores running background tasks: compaction only summarizes the conversation and leaves the
     * provider and its tasks running, so a long background wait (a delegation poll, a watcher) that outlives the whole
     * idle-compaction window must not keep the prompt cache from being compacted before it expires. Suspension and away
     * recaps keep the stricter rule.
     */
    idleLaunchId(terminalId: string, isCompaction = false): string | undefined {
        const { database, states } = this.host;
        const state = states.get(terminalId);
        const terminal = database.getTerminal(terminalId);
        return !this.host.hasStart(terminalId) &&
            terminal?.agentSessionId !== undefined &&
            isChatIdleForSuspension(state, terminal, isCompaction)
            ? state?.launchId
            : undefined;
    }

    /**
     * Batch or idle compaction: runs the provider's native compaction on an idle Chat, through the send chain, only
     * while the same launch is still idle when the command reaches the head of the chain. Rejects otherwise. An `idle`
     * compaction labels its `compacted` notice so the transcript says Caxri ran it before the cache expired.
     *
     * An `idle` compaction first asks the provider for its plan limits: with a window used up, the command would only
     * fail into the limit (and leave an error the user did not ask for), so it records the hold on the Chat
     * (`idleCompactionHold`) and resolves `usageLimited` instead of sending.
     */
    async compactIdle(
        terminalId: string,
        launchId: string,
        reason: 'batch' | 'idle' = 'batch',
    ): Promise<'submitted' | 'usageLimited'> {
        const state = this.host.states.get(terminalId);
        assertE2EAgentChatInput(readE2EAgentPolicy(), '/compact');
        this.host.states.assertUsage(terminalId, 'idle_compaction');
        if (!state || state.launchId !== launchId)
            throw new CaxriError('CONFLICT', 'This Chat changed before compaction');
        let outcome: 'submitted' | 'usageLimited' = 'submitted';
        await this.host.enqueue(terminalId, state, async (session) => {
            if (state.launchId !== launchId || this.idleLaunchId(terminalId, true) !== launchId)
                throw new CaxriError('CONFLICT', 'This Chat changed before compaction');
            if (!isAgentChatCommandListed(state.projection.snapshot, 'compact'))
                throw new CaxriError('VALIDATION', '/compact is not available in this Chat');
            if (reason === 'batch') return session.runCommand('compact', undefined);
            const resetsAt = await planLimitedUntil(session, state.projection.snapshot.model);
            const lastResponseAt = state.projection.snapshot.usage?.lastResponseAt;
            if (resetsAt !== undefined && lastResponseAt !== undefined) {
                outcome = 'usageLimited';
                this.host.states.apply(terminalId, [
                    { op: 'state', state: { idleCompactionHold: { lastResponseAt, resetsAt } } },
                ]);
                return;
            }
            state.projection.noteIdleCompaction();
            try {
                await session.runCommand('compact', undefined);
            } catch (error) {
                state.projection.forgetIdleCompaction();
                throw error;
            }
        });
        return outcome;
    }

    /**
     * Stops a background Chat's provider but keeps its projection, so every Client still shows the conversation, and
     * records the Terminal as `suspended`. It runs on the send chain, so input accepted before it is delivered first
     * and input accepted after it starts the provider again on the same Agent Session, as does the next read or
     * `resumeSuspended`. It stops only while the Chat is still the same one and idle when the stop reaches the head of
     * the chain; an `observation` stop also needs the read lease still held, because input since the decision means the
     * Chat is in use. Returns the record, or `undefined` when the Chat was no longer eligible.
     */
    async suspendIdle(
        terminalId: string,
        reason: 'idle' | 'observation',
    ): Promise<TerminalRecord | undefined> {
        const { database, states } = this.host;
        const state = states.get(terminalId);
        if (!state) return undefined;
        const previous = state.sendQueue;
        const run = (async () => {
            await previous;
            if (states.get(terminalId) !== state || !this.isSuspendable(terminalId)) return;
            if (reason === 'observation' && state.readLeaseAt === undefined) return;
            // The requested exit records `suspended` through this flag whenever it lands; a provider (Claude) may report
            // it after `close` resolves, and writing here instead could overwrite a start that began since.
            states.snapshotCache.flush(terminalId, state.projection.snapshot);
            state.suspending = true;
            const { session } = state;
            await session?.close();
            if (state.session === session) state.session = undefined;
            return database.getTerminal(terminalId);
        })();
        state.sendQueue = Promise.allSettled([run]);
        return run;
    }

    /**
     * Selecting a Session starts its suspended Chats again, as it restores suspended PTYs. Only a Chat this process
     * suspended is started: one an earlier Server Core left `suspended` resumes lazily on its next read, like any idle
     * Chat after a restart.
     */
    resumeSuspended(
        sessionId: string,
        start: (terminalId: string, state: ChatState) => void,
    ): void {
        for (const terminal of this.host.database.listTerminals(sessionId)) {
            const state = this.host.states.get(terminal.id);
            if (!state || state.session || terminal.lastProcessState !== 'suspended') continue;
            start(terminal.id, state);
        }
    }
}

/**
 * Puts a Chat whose provider a read is about to start on an observation lease: the provider is only there so the Chat
 * can be shown, and `enqueueOn` (any input) ends the lease. This covers a new Chat opened and left without a message,
 * whose provider would otherwise stay running until its Session closes.
 */
export function leaseReadStart(state: ChatState): void {
    state.readLeaseAt = Date.now();
}
