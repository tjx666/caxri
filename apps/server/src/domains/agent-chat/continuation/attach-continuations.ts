import type { CaxriDatabase } from '../../db';
import type { ChatStateDelivery, ChatStates } from '../chat-states';
import type { ChatNetworkRetries } from './chat-network-retries';
import type { ChatUsageContinuation } from './chat-usage-continuation';
import type { ChatUsageLimitWaits } from './chat-usage-limit-waits';
import type { ProjectionUsageLimitWaits } from './usage-continuation-stamp';

/**
 * Binds one Terminal's projection callbacks to a {@link ChatUsageLimitWaits} instance.
 */
export function bindProjectionUsageLimitWaits(
    database: Pick<CaxriDatabase, 'getTerminal'>,
    usage: ChatUsageContinuation | undefined,
    terminalId: string,
    waits: ChatUsageLimitWaits,
): ProjectionUsageLimitWaits {
    return {
        stateOf: (turnId) => waits.stateOf(terminalId, turnId),
        replayNotice: () => waits.replayNotice(terminalId),
        observeGuardStop: (turnId) => {
            const provider = database.getTerminal(terminalId)?.provider;
            const guard = usage?.view(terminalId);
            // A guard that lifted before the stop landed leaves nothing to wait for.
            if (provider && guard)
                waits.observeGuardStop(terminalId, provider, turnId, guard.resetsAt, guard.window);
        },
        observeFailure: (notice) => {
            const provider = database.getTerminal(terminalId)?.provider;
            if (provider) waits.observeFailure(terminalId, provider, notice);
        },
    };
}

/**
 * Attaches the Chat continuation coordinators (`usage`, `usageLimitWaits`, and `networkRetries`) to the service once
 * `ChatStates` exists.
 */
export function attachChatContinuations(
    coordinators: {
        usage?: ChatUsageContinuation;
        usageLimitWaits?: ChatUsageLimitWaits;
        networkRetries?: ChatNetworkRetries;
    },
    host: {
        states: ChatStates;
        interrupt(terminalId: string): Promise<void>;
        start(terminalId: string): Promise<void>;
        deliver(terminalId: string, deliver: ChatStateDelivery): Promise<void>;
        configure(terminalId: string, change: { model: string }): Promise<void>;
    },
): void {
    coordinators.usage?.attach({
        states: host.states,
        interrupt: (id) => host.interrupt(id),
        start: (id) => host.start(id),
        deliver: (id, deliver) => host.deliver(id, deliver),
        configure: (id, change) => host.configure(id, change),
    });
    coordinators.usageLimitWaits?.attach({
        states: host.states,
        deliver: (id, deliver) => host.deliver(id, deliver),
        republishGuard: (id) => coordinators.usage?.republish(id),
    });
    coordinators.networkRetries?.attach({
        states: host.states,
        deliver: (id, deliver) => host.deliver(id, deliver),
    });
}
