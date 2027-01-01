import { randomUUID } from 'node:crypto';

import type { AgentChatMessageInput, AgentChatResponse } from '@caxri/protocol';
import { CaxriError } from '@caxri/protocol';

import { touchSessionUserMessage } from '../../db';
import { isAgentChatCommandListed } from '../chat-items';
import { requireChatTerminal } from '../chat-launch';
import type { AgentChatProviderSession } from '../chat-provider';
import { isTurnNotSteerable } from '../chat-provider';
import { sendStartingTurn } from '../chat-session-logs';
import type { ChatState, ChatStateDelivery, ChatStates } from '../chat-states';
import type { AgentChatServiceOptions } from '../service-options';
import type { ChatFollowUpQueue } from './follow-up-queue';

/**
 * What the queue card's actions need from the Chat service: the Terminal record to check it is a Chat, the live Chat
 * states that own each queue, and the per-Chat input chain a send-now joins.
 */
export interface ChatQueueActionsHost {
    options: Pick<AgentChatServiceOptions, 'database'>;
    states: ChatStates;
    enqueue(terminalId: string, deliver: ChatStateDelivery): Promise<void>;
}

/**
 * A Chat without live state has nothing queued, so an action on one of its entries is a `CONFLICT`.
 */
function queueOf(host: ChatQueueActionsHost, terminalId: string): ChatFollowUpQueue {
    requireChatTerminal(host.options.database, terminalId);
    const state = host.states.get(terminalId);
    if (!state) throw new CaxriError('CONFLICT', 'This message is no longer queued');
    return state.followUps;
}

/**
 * The queue card's Delete.
 */
export function removeQueued(host: ChatQueueActionsHost, terminalId: string, id: string): void {
    queueOf(host, terminalId).removeForUndo(id);
}

/**
 * The Undo of the queue card's Delete: puts the entry back in its place.
 */
export function restoreQueued(host: ChatQueueActionsHost, terminalId: string, id: string): void {
    queueOf(host, terminalId).restoreRemoved(id);
}

/**
 * The queue card's Edit of a message with images: rewrites its text in place and keeps the images.
 */
export function editQueued(
    host: ChatQueueActionsHost,
    terminalId: string,
    id: string,
    text: string,
): void {
    queueOf(host, terminalId).editText(id, text);
}

/**
 * The queue card's Edit: takes a queued message back and returns its full text; see `ChatFollowUpQueue.takeForEdit`.
 */
export function takeQueued(
    host: ChatQueueActionsHost,
    terminalId: string,
    id: string,
): { text: string } {
    return queueOf(host, terminalId).takeForEdit(id);
}

/**
 * Sends one queued message ahead of the rest: it steers the running turn, or starts a turn when the Chat is idle.
 */
export async function sendQueuedNow(
    host: ChatQueueActionsHost,
    terminalId: string,
    id: string,
): Promise<void> {
    host.states.assertUsage(terminalId, 'chat_queue');
    await host.enqueue(terminalId, async (session, state) => {
        const entry = state.followUps.entry(id);
        const isSteering = Boolean(state.projection.snapshot.activeTurnId);
        if (isSteering && entry.kind === 'command')
            throw new CaxriError('CONFLICT', 'A command cannot join a running turn');
        await state.followUps.sendNow(session, id, isSteering ? 'steered' : 'queued');
    });
}

/**
 * The queue header's Resume; true when it released queued inputs. A Chat without live state has no paused queue to
 * resume.
 */
export function didResumeQueue(host: ChatQueueActionsHost, terminalId: string): boolean {
    requireChatTerminal(host.options.database, terminalId);
    host.states.assertUsage(terminalId, 'chat_queue');
    return host.states.get(terminalId)?.followUps.resume() ?? false;
}

/**
 * Delivers a message from the head of the Chat's send chain. While a turn runs it steers that turn when asked to, and
 * otherwise waits in the queue; a steer the running turn refuses (a Codex review or compaction) waits there too instead
 * of failing.
 */
export async function deliverChatMessage(
    session: AgentChatProviderSession,
    state: ChatState,
    message: Omit<AgentChatMessageInput, 'delivery'>,
    delivery: 'queue' | 'steer',
): Promise<void> {
    if (delivery === 'steer' && state.projection.snapshot.activeTurnId) {
        try {
            await session.send(message, { delivery: 'steered' });
            state.followUps.logSteered();
            return;
        } catch (error) {
            if (!isTurnNotSteerable(error)) throw error;
        }
        state.followUps.add({ id: randomUUID(), kind: 'message', message });
        return;
    }
    if (state.followUps.mustWait()) {
        state.followUps.add({ id: randomUUID(), kind: 'message', message });
        return;
    }
    await sendStartingTurn(session, state, message);
}

/**
 * Whether a bare `/compact` would only compact the conversation a second time in a row: a compaction is already
 * running, or another bare `/compact` already waits in the queue. Queued, it would start a second compaction right
 * after the first, spending time and quota on a context that was just summarized; a doubled click or key that sends the
 * command twice ended exactly that way. A `/compact` with instructions still queues, since the user asked for a
 * specific summary.
 */
function isRepeatedCompact(
    state: ChatState,
    name: string,
    arguments_: string | undefined,
): boolean {
    if (name !== 'compact' || arguments_ !== undefined) return false;
    return (
        state.projection.snapshot.operation === 'compacting' ||
        state.followUps.holdsBareCommand(name)
    );
}

/**
 * Delivers one of the provider's slash commands from the head of the Chat's send chain. It waits in the follow-up queue
 * while a turn runs, unless the provider runs it beside the turn (`isImmediateCommand`) or has to stop the turn for it
 * (`stopsTurnForCommand`, labeled as the user's Stop).
 */
export async function deliverChatCommand(
    session: AgentChatProviderSession,
    state: ChatState,
    name: string,
    arguments_: string | undefined,
): Promise<void> {
    if (!isAgentChatCommandListed(state.projection.snapshot, name))
        throw new CaxriError('VALIDATION', `/${name} is not available in this Chat`);
    const trimmed = arguments_?.trim() ? arguments_ : undefined;
    if (isRepeatedCompact(state, name, trimmed)) {
        state.followUps.logAbsorbed();
        return;
    }
    if (session.stopsTurnForCommand?.(name, trimmed)) state.projection.noteStopRequest('user');
    else if (!session.isImmediateCommand?.(name) && state.followUps.mustWait()) {
        state.followUps.add({
            id: randomUUID(),
            kind: 'command',
            name,
            ...(trimmed !== undefined && { arguments: trimmed }),
        });
        return;
    }
    await session.runCommand(name, trimmed);
}

/**
 * Records the Session's latest human message/reply timestamp and broadcasts the record change so Desktop and Mobile
 * update their recently chatted lists immediately.
 */
export function recordChatUserMessage(
    options: Pick<AgentChatServiceOptions, 'database' | 'send'>,
    terminalId: string,
): void {
    const terminal = options.database.getTerminal(terminalId);
    if (!terminal) return;
    if (touchSessionUserMessage(options.database.database, terminal.sessionId) === undefined)
        return;
    options.send({
        event: 'state.changed',
        payload: { kind: 'records', sessionIds: [terminal.sessionId], terminalIds: [] },
    });
}

/**
 * Answers a pending Chat permission or question request and stamps the Session's latest user message timestamp.
 */
export function respondToChatRequest(
    options: Pick<AgentChatServiceOptions, 'database' | 'send'>,
    states: ChatStates,
    terminalId: string,
    requestId: string,
    response: AgentChatResponse,
): void {
    requireChatTerminal(options.database, terminalId);
    const session = states.get(terminalId)?.session;
    if (!session) throw new CaxriError('CONFLICT', 'This request is no longer pending');
    session.respond(requestId, response);
    recordChatUserMessage(options, terminalId);
}
