import type { TerminalKind, TerminalRecord } from '@caxri/protocol';

import type { AgentChatService } from '../agent-chat';
import type { AgentCoordinator, AgentTranscriptWatcher } from '../agents';
import type { CaxriDatabase } from '../db';
import type { DomainDependencies, DomainHandlers } from '../domain-services';
import type { MobileTerminalMutationQueue } from '../mobile';
import type { createTerminalCreation } from './creation';
import type { TerminalManager } from './manager';

interface TerminalLifecycleHandlerOptions {
    agentChat: Pick<AgentChatService, 'close' | 'delegation' | 'isLive'>;
    coordinator: Pick<
        AgentCoordinator,
        'forgetTerminal' | 'probeSessionPrimaryAgent' | 'probeTerminal'
    >;
    createAndStartTerminal: ReturnType<typeof createTerminalCreation>['createAndStartTerminal'];
    createChatTerminal: (
        sessionId: string,
        kind: TerminalKind,
        cwd?: string,
    ) => Promise<TerminalRecord>;
    database: CaxriDatabase;
    mobileTerminalMutations: MobileTerminalMutationQueue;
    send: DomainDependencies['send'];
    terminals: Pick<TerminalManager, 'close'>;
    transcripts: Pick<AgentTranscriptWatcher, 'forgetTerminal'>;
}

/**
 * Creating and closing a Terminal on either surface. A Chat is created without a PTY and its provider starts on the
 * first read; closing one ends its provider process alongside the record.
 */
export function createTerminalLifecycleHandlers(options: TerminalLifecycleHandlerOptions) {
    const { agentChat, coordinator } = options;
    const sendRecordsChange = (sessionIds: readonly string[], terminalIds: readonly string[]) =>
        options.send({
            event: 'state.changed',
            payload: {
                kind: 'records',
                sessionIds: [...sessionIds],
                terminalIds: [...terminalIds],
            },
        });
    const handlers: Pick<
        DomainHandlers,
        'terminal.close' | 'terminal.create' | 'terminal.createInExternalDirectory'
    > = {
        'terminal.create': async ({ sessionId, kind, cwd, surface }) => {
            const terminal =
                surface === 'chat'
                    ? await options.createChatTerminal(sessionId, kind, cwd)
                    : await options.createAndStartTerminal(sessionId, kind, cwd);
            if (terminal.provider) coordinator.probeTerminal(terminal.id);
            sendRecordsChange([sessionId], [terminal.id]);
            return terminal;
        },
        'terminal.createInExternalDirectory': async ({ sessionId, cwd }) => {
            const terminal = await options.createAndStartTerminal(
                sessionId,
                'shell',
                cwd,
                undefined,
                cwd,
            );
            sendRecordsChange([sessionId], [terminal.id]);
            return terminal;
        },
        'terminal.close': ({ terminalId }) => closeTerminal(options, terminalId),
    };
    return {
        handlers,
        closeFailedChat: async (id: string, isEligible: () => boolean) => {
            await closeTerminal(options, id, () => {
                const snapshot = agentChat.delegation.snapshot(id);
                return (
                    snapshot?.status === 'failed' &&
                    snapshot.failure?.reason === 'handshake_failed' &&
                    snapshot.turns.length === 0 &&
                    !agentChat.isLive(id) &&
                    agentChat.delegation.inputEpoch(id) === 0 &&
                    isEligible()
                );
            });
        },
    };
}

/**
 * Serialize automatic replacement with manual restarts and recheck eligibility after acquiring the lock.
 */
function closeTerminal(
    options: TerminalLifecycleHandlerOptions,
    terminalId: string,
    isEligible?: () => boolean,
) {
    const { agentChat, coordinator, database, send, terminals } = options;
    return options.mobileTerminalMutations.run(terminalId, () => {
        if (isEligible && !isEligible()) return null;
        const sessionId = database.getTerminal(terminalId)?.sessionId;
        coordinator.forgetTerminal(terminalId);
        options.transcripts.forgetTerminal(terminalId);
        void agentChat.close(terminalId);
        terminals.close(terminalId);
        if (sessionId) coordinator.probeSessionPrimaryAgent(sessionId);
        send({
            event: 'state.changed',
            payload: {
                kind: 'records',
                sessionIds: sessionId ? [sessionId] : [],
                terminalIds: [terminalId],
            },
        });
        return null;
    });
}
