import type { AgentChatPatchOperation } from '@caxri/protocol';

import { isOnePasswordCliCall } from './one-password-command';

/**
 * Tracks each Chat's running commands that call the 1Password CLI, the live `onePasswordCommand` Terminal field. While
 * one runs, 1Password may show its own authorization prompt, which names only the app (Caxri) and the account; the
 * status bar reads this field to say which Session asked and with which command (issue #4236). Memory only: a command
 * cannot outlive the provider process that runs it, and the provider ends with Server Core.
 */
export class ChatOnePasswordRequests {
    /**
     * Running `op` commands per Terminal, keyed by item ID in start order.
     */
    private readonly running = new Map<string, Map<string, string>>();

    constructor(private readonly publish: (terminalId: string) => void) {}

    /**
     * The most recently started running `op` command of a Chat, if any.
     */
    command(terminalId: string): string | undefined {
        const commands = this.running.get(terminalId);
        if (!commands) return undefined;
        let latest: string | undefined;
        for (const command of commands.values()) latest = command;
        return latest;
    }

    /**
     * Follows one applied patch. `isTurnActive` is whether the Chat still has a turn running afterwards: a settled turn
     * runs no command, so it also clears an entry whose final `upsertItem` never arrived (an interrupted provider).
     */
    observe(
        terminalId: string,
        operations: readonly AgentChatPatchOperation[],
        isTurnActive: boolean,
    ): void {
        // Every streamed text delta lands here; a Chat with nothing tracked and no command in the patch costs one scan.
        if (
            !this.running.has(terminalId) &&
            operations.every(
                (operation) =>
                    !(operation.op === 'upsertItem' && operation.item.type === 'command'),
            )
        )
            return;
        const before = this.command(terminalId);
        const commands = new Map(this.running.get(terminalId));
        for (const operation of operations) {
            if (operation.op === 'reset') commands.clear();
            if (operation.op !== 'upsertItem' || operation.item.type !== 'command') continue;
            const { id, command, status } = operation.item;
            if (status === 'running' && isOnePasswordCliCall(command)) {
                // Re-inserting keeps start order meaningful only for a new item; an update keeps its place.
                if (!commands.has(id)) commands.set(id, command);
            } else commands.delete(id);
        }
        if (!isTurnActive) commands.clear();
        if (commands.size === 0) this.running.delete(terminalId);
        else this.running.set(terminalId, commands);
        if (this.command(terminalId) !== before) this.publish(terminalId);
    }

    /**
     * Drops a Chat whose state was dropped; its commands are no longer Caxri's to report.
     */
    forget(terminalId: string): void {
        if (this.running.delete(terminalId)) this.publish(terminalId);
    }
}
