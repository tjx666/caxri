import type { AgentChatSnapshot, AgentProvider, TerminalRecord } from '@caxri/protocol';
import { agentProviderCatalog, CaxriError } from '@caxri/protocol';

import type { ChatProjection } from '../chat-projection';
import type { AgentChatProviderSession } from '../chat-provider';
import type { ChatFollowUpQueue } from '../queue/follow-up-queue';

export type ChatTerminal = TerminalRecord & { provider: AgentProvider };

/**
 * Who asked a running turn to stop, as its fold label names it.
 */
export type ChatStopper = NonNullable<AgentChatSnapshot['turns'][number]['stoppedBy']>;

/**
 * Why a Chat state is being torn down: `closed` (close, delete, archive, surface switch, shutdown), `detached` (handed
 * to another client, recorded on the Terminal until `session.resume`), or `replaced` (restart).
 */
type ChatRetirement = 'closed' | 'detached' | 'replaced';

export interface ChatState {
    projection: ChatProjection;
    session?: AgentChatProviderSession;
    launchId?: string;
    /**
     * True when this state opened with a persisted tail snapshot from `agent_chat_snapshots`.
     */
    hydratedFromCache?: boolean;
    /**
     * Settles after the last accepted send. Serializes sends so two quick messages cannot both start a turn.
     */
    sendQueue: Promise<unknown>;
    followUps: ChatFollowUpQueue;
    /**
     * Set synchronously when a teardown begins, before it awaits the provider. The admission fence refuses a retiring
     * state, so input queued behind the teardown, or a start racing it, can never spawn a provider for a Chat that is
     * going away. Reports from the session being stopped are deliberately not fenced by it: its final operations and
     * lifecycle events (an interrupted turn, resolved attention) must still land.
     */
    retiring?: ChatRetirement;
    /**
     * Set while idle suspension stops the provider, so its requested exit records `suspended` (restored on selection)
     * instead of `stopped`, whenever the exit lands. The next start clears it.
     */
    suspending?: boolean;
    /**
     * When a read started this Chat's provider, cleared by any input, so a provider that only exists because someone
     * looked at the Chat can be reclaimed (`CHAT_OBSERVATION_LEASE_MS`). Survives a reclaim, so the next read-started
     * provider of the same unused Chat is reclaimed too.
     */
    readLeaseAt?: number;
    /**
     * Set by the first input admitted to the send chain (a message, command, or configuration change) and never
     * cleared, so `AgentChatService.isUntouched` can tell a new Chat nobody used from one whose input is still in
     * flight before any row reaches the projection.
     */
    receivedInput?: boolean;
    /**
     * Side questions (`/btw` and the continuation handoff) the provider is answering now. They bypass the send chain
     * and leave the projection untouched, so suspension reads this count to avoid stopping the provider mid-answer.
     */
    sideQuestions?: number;
    /**
     * The Client request that started the running turn (`null` when no request did), taken by its
     * `agent_chat.turn_finished` record. Every provider start clears it.
     */
    turnStartRequestId?: string | null;
}

/**
 * Input delivery for a Chat's serialized send chain, given the state it was admitted under so it never re-resolves (and
 * so implicitly recreates) the Terminal's state after a teardown.
 */
export type ChatStateDelivery = (
    session: AgentChatProviderSession,
    state: ChatState,
) => Promise<void>;

/**
 * The Chat's open provider session, or an `UNAVAILABLE` error carrying the recorded start failure when it is not
 * running.
 */
export function requireOpenChatSession(
    state: ChatState,
    provider: AgentProvider,
): AgentChatProviderSession {
    if (state.session?.isOpen) return state.session;
    throw new CaxriError(
        'UNAVAILABLE',
        state.projection.snapshot.failure?.detail ??
            `${agentProviderCatalog[provider].displayName} Chat is not running`,
    );
}
