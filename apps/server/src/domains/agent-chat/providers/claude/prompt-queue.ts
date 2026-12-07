import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentChatItem, AgentChatPatchOperation } from '@caxri/protocol';
import { CaxriError } from '@caxri/protocol';

import { turnEndedError } from '../../chat-provider';

/**
 * The prompt stream the SDK reads user messages from. It stays open for the whole process lifetime so one Claude Code
 * process serves every turn; ending it closes Claude Code's stdin.
 */
export class PromptQueue implements AsyncIterable<SDKUserMessage> {
    private readonly queued: SDKUserMessage[] = [];

    private waiter: ((result: IteratorResult<SDKUserMessage>) => void) | undefined;

    private isEnded = false;

    push(message: SDKUserMessage): void {
        if (this.isEnded) return;
        const waiter = this.waiter;
        this.waiter = undefined;
        if (waiter) waiter({ value: message, done: false });
        else this.queued.push(message);
    }

    end(): void {
        this.isEnded = true;
        const waiter = this.waiter;
        this.waiter = undefined;
        waiter?.({ value: undefined, done: true });
    }

    [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
        return {
            next: async () => {
                const message = this.queued.shift();
                if (message) return { value: message, done: false };
                if (this.isEnded) return { value: undefined, done: true };
                return new Promise((resolve) => {
                    this.waiter = resolve;
                });
            },
        };
    }
}

/**
 * The messages steered into the running turn that Claude Code has not taken in yet. A steered prompt goes out with
 * `priority: 'next'`, which Claude Code folds in only at its next model request, so a reply already streaming never saw
 * it. The projection shows such a message at once but marked `isAwaitingAgent`, which keeps it after every later item,
 * and the mark comes off when Claude Code echoes the prompt's uuid (`--replay-user-messages`). That echo arrives at the
 * fold, right before the request that reads it, not when the prompt is received: verified with Agent SDK 0.3.304 for a
 * steer sent while a tool ran and one sent while text streamed.
 */
export class ClaudeSteers {
    private readonly awaiting = new Map<string, AgentChatItem>();

    /**
     * The held prompts that are a delegating Agent's redirect into an exact turn (see `ClaudeTurns`).
     */
    private readonly redirects = new Set<string>();

    constructor(private readonly apply: (operations: AgentChatPatchOperation[]) => void) {}

    /**
     * The item to show for a steered prompt, marked until Claude Code takes it in. A prompt sent into an exact turn
     * (`exactTurnId`) is a delegating Agent's redirect.
     */
    hold(item: AgentChatItem, { exactTurnId }: { exactTurnId?: string } = {}): AgentChatItem {
        if (item.type !== 'userMessage') return item;
        this.awaiting.set(item.id, item);
        if (exactTurnId !== undefined) this.redirects.add(item.id);
        return { ...item, isAwaitingAgent: true };
    }

    /**
     * Whether a redirect is still held, so Claude Code has yet to take it in.
     */
    get isAwaitingRedirect(): boolean {
        return this.redirects.size > 0;
    }

    /**
     * Claude Code echoed a prompt it took in; a held one now stays where it is.
     */
    onReplay(uuid: string): void {
        this.redirects.delete(uuid);
        const item = this.awaiting.get(uuid);
        if (!item) return;
        this.awaiting.delete(uuid);
        this.apply([{ op: 'upsertItem', item }]);
    }

    /**
     * Releases every held prompt once no turn runs, or the process ended, without folding it in (an interrupt, a
     * crash), so none keeps pushing later items above it.
     */
    releaseAll(): void {
        this.redirects.clear();
        if (this.awaiting.size === 0) return;
        const items = this.awaiting.values().toArray();
        this.awaiting.clear();
        this.apply(items.map((item) => ({ op: 'upsertItem', item })));
    }
}

/**
 * `withTimeout` option for a Claude SDK control call: a stalled Claude rejects with `TIMEOUT` instead of resolving
 * empty.
 */
export const claudeTimeout = {
    reject: () => new CaxriError('TIMEOUT', 'Claude did not respond'),
};

/**
 * Why Claude refuses an exact-turn steer (`ChatInputOptions.exactTurnId`, which a delegating Agent's redirect uses), or
 * `undefined` when the steer may go out. A finished or replaced turn is `turnEnded`, and nothing is sent. A running
 * turn takes it as an ordinary steer: when the turn's result comes first, `ClaudeTurns` holds the turn open until
 * Claude Code runs the redirect.
 */
export function claudeExactTurnRefusal(
    { activeTurnId }: { activeTurnId?: string },
    { exactTurnId }: { exactTurnId?: string } = {},
): CaxriError | undefined {
    return exactTurnId === undefined || activeTurnId === exactTurnId ? undefined : turnEndedError();
}
