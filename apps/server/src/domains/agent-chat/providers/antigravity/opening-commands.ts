import type { AgentChatCommand } from '@caxri/protocol';

/**
 * Maximum time an Antigravity open waits for its opening `available_commands_update`. Real `agy acp` runs emit it
 * within 88 ms after advertising models (p99 ~53 ms).
 */
export const ANTIGRAVITY_OPENING_COMMANDS_WAIT_MS = 1_000;

/**
 * Whether a provider slash command list advertises `/compact`.
 */
export function hasCompactCommand(commands: readonly AgentChatCommand[]): boolean {
    return commands.some((command) => command.name === 'compact');
}

/**
 * Tracks the latest `available_commands_update` received for the current Antigravity open cycle so startup can wait
 * briefly for the command registry and recycle once if `/compact` was omitted after a transient model fetch failure.
 */
export class AntigravityOpeningCommands {
    private received: readonly AgentChatCommand[] | undefined;

    private readonly waiters = new Set<
        (commands: readonly AgentChatCommand[] | undefined) => void
    >();

    private settle(commands: readonly AgentChatCommand[] | undefined): void {
        if (this.waiters.size === 0) return;
        const pending = [...this.waiters];
        this.waiters.clear();
        for (const resolve of pending) resolve(commands);
    }

    /**
     * Starts a fresh open cycle, cancelling any waiter left from the previous cycle.
     */
    reset(): void {
        this.received = undefined;
        this.settle(undefined);
    }

    /**
     * Records the commands delivered for the current open cycle and wakes any waiter.
     */
    observe(commands: readonly AgentChatCommand[]): void {
        this.received = commands;
        this.settle(commands);
    }

    /**
     * Cancels pending waiters when the process ends or closes.
     */
    close(): void {
        this.settle(undefined);
    }

    /**
     * Resolves immediately when commands have already arrived, or waits up to `timeoutMs` for the first update.
     */
    async wait(timeoutMs: number): Promise<readonly AgentChatCommand[] | undefined> {
        if (this.received !== undefined) return this.received;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await new Promise<readonly AgentChatCommand[] | undefined>((resolve) => {
                const finish = (commands: readonly AgentChatCommand[] | undefined): void => {
                    this.waiters.delete(finish);
                    resolve(commands);
                };
                this.waiters.add(finish);
                timer = setTimeout(() => finish(undefined), timeoutMs);
                timer.unref();
            });
        } finally {
            if (timer !== undefined) clearTimeout(timer);
        }
    }
}
