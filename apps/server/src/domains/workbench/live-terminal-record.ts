import type {
    AgentProvider,
    AgentUsageGuard,
    TerminalRecord,
    TerminalSubagentSummary,
} from '@caxri/protocol';

export interface LiveTerminalRecordOptions {
    /**
     * `false` skips the Chat's subagent summaries for a caller that never exposes them.
     */
    includeSubagents?: boolean;
    /**
     * Every Chat's summaries read in one query, for a caller projecting many Terminals at once; without it each Chat
     * reads its own rows.
     */
    subagentsByTerminal?: ReadonlyMap<string, readonly TerminalSubagentSummary[]>;
}

/**
 * Adds what only a running Server Core knows to a stored Terminal row before any Client sees it: the live Agent
 * subphase, the time a usage-limit wait continues, a Chat's running background task count and 1Password CLI command, a
 * PTY Agent's weekly usage guard, the PTY's process id, and a Chat's persisted subagent summaries (read from SQLite, so
 * projecting them starts no provider the way `agentChat.read` does).
 */
export function createLiveTerminalRecord(
    coordinator: { agentOperation(terminalId: string): TerminalRecord['agentOperation'] },
    terminals: { processId(terminalId: string): number | undefined },
    /**
     * The persisted summaries; injected so this module does not import the Chat domain (which depends on Terminal and
     * Workbench).
     */
    summaries: { list(terminalId: string): readonly TerminalSubagentSummary[] },
    /**
     * The Chat usage-limit waits, injected for the same reason as `summaries`.
     */
    usageLimitWaits: { waitingAt(terminalId: string): number | undefined },
    /**
     * The weekly usage guard of a provider, injected for the same reason; projected onto PTY Agent Terminals only.
     */
    usageGuards: { current(provider: AgentProvider): AgentUsageGuard | undefined },
    /**
     * The Chats' running background task counts, injected for the same reason as `summaries`.
     */
    backgroundTasks: { count(terminalId: string): number | undefined },
    /**
     * The Chats' running 1Password CLI commands, injected for the same reason as `summaries`.
     */
    onePasswordRequests: { command(terminalId: string): string | undefined },
): (terminal: TerminalRecord, options?: LiveTerminalRecordOptions) => TerminalRecord {
    return (terminal, options) => {
        const isChat = terminal.surface === 'chat';
        const subagents =
            !isChat || options?.includeSubagents === false
                ? undefined
                : options?.subagentsByTerminal
                  ? options.subagentsByTerminal.get(terminal.id)
                  : summaries.list(terminal.id);
        const guard =
            !isChat && terminal.provider ? usageGuards.current(terminal.provider) : undefined;
        return {
            ...terminal,
            ...(guard && {
                usageGuard: {
                    usedPercent: guard.usedPercent,
                    resetsAt: guard.resetsAt,
                    window: guard.window,
                    ...(guard.thresholdPercent !== undefined && {
                        thresholdPercent: guard.thresholdPercent,
                    }),
                },
            }),
            ...(subagents && subagents.length > 0 && { subagents: [...subagents] }),
            agentOperation: coordinator.agentOperation(terminal.id),
            usageLimitWaitAt: usageLimitWaits.waitingAt(terminal.id),
            backgroundTaskCount: isChat ? backgroundTasks.count(terminal.id) : undefined,
            onePasswordCommand: isChat ? onePasswordRequests.command(terminal.id) : undefined,
            processId: terminals.processId(terminal.id),
        };
    };
}
