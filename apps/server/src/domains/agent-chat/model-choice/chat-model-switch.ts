import type { AgentChatModelSwitchState, AgentChatSnapshot } from '@caxri/protocol';
import { agentChatPendingKnownQueueLength, CaxriError, toWireError } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';

import type { ChatStateDelivery, ChatStates } from '../chat-states';
import type { ChatUsageContinuation } from '../continuation/chat-usage-continuation';
import * as queueActions from '../queue/actions';

/**
 * How often the switch checks whether the compaction it started has finished. `agy acp` answers `/compact` only when
 * the compaction turn ends, and the Chat service exposes no turn-end hook outside the projection, so the projection is
 * polled; the poll stops at the turn's end or {@link COMPACTION_TIMEOUT_MS}.
 */
const COMPACTION_POLL_MS = 250;

/**
 * The longest a compaction may run before the switch goes on without it: a long conversation takes a few minutes.
 */
const COMPACTION_TIMEOUT_MS = 10 * 60_000;

/**
 * The parts of the Chat service a model switch drives.
 */
export interface ChatModelSwitchHost {
    states: ChatStates;
    logger: StructuredLogger;
    usage: Pick<ChatUsageContinuation, 'assertModel' | 'view'>;
    /**
     * Appends input to the Chat's send chain without the usage guard's admission, as the compaction runs on the budget
     * the guard kept.
     */
    deliver(terminalId: string, deliver: ChatStateDelivery): Promise<void>;
    configure(terminalId: string, change: { model: string }): Promise<void>;
    observeHumanInput(terminalId: string): void;
    now?: () => number;
}

export interface ChatModelSwitchRequest {
    model: string;
    turnId?: string;
    compact?: true;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

function setModelSwitchState(
    states: ChatStates,
    terminalId: string,
    modelSwitch: AgentChatModelSwitchState | null,
): void {
    if (!states.get(terminalId)) return;
    states.apply(terminalId, [{ op: 'state', state: { modelSwitch } }]);
}

/**
 * Waits for the compaction turn running in the Chat to end, and reports how it ended.
 */
async function compactionOutcome(
    read: () => AgentChatSnapshot | undefined,
    now: () => number,
): Promise<'completed' | 'failed' | 'interrupted' | 'timeout'> {
    const deadline = now() + COMPACTION_TIMEOUT_MS;
    let turnId = read()?.activeTurnId;
    while (now() < deadline) {
        const snapshot = read();
        if (!snapshot) return 'failed';
        turnId ??= snapshot.activeTurnId;
        if (!snapshot.activeTurnId && snapshot.operation !== 'compacting') {
            const turn = snapshot.turns.find((candidate) => candidate.id === turnId);
            if (turn?.status === 'interrupted' && turn.stoppedBy === 'user') return 'interrupted';
            return turn?.status === 'completed' ? 'completed' : 'failed';
        }
        // eslint-disable-next-line no-await-in-loop -- polling one turn until it ends; see COMPACTION_POLL_MS.
        await sleep(COMPACTION_POLL_MS);
    }
    return 'timeout';
}

/**
 * Takes "Continue with {model}" off the Chat's usage-limit notices once it switched: the offer was for the model group
 * that ran out, which the Chat no longer runs on.
 */
function dropSwitchOffers(states: ChatStates, terminalId: string): void {
    const items = states.get(terminalId)?.projection.snapshot.items ?? [];
    states.apply(
        terminalId,
        items.flatMap((item) => {
            if (item.type !== 'notice' || !item.usageLimit?.switchModel) return [];
            const usageLimit = { ...item.usageLimit };
            delete usageLimit.switchModel;
            return [{ op: 'upsertItem' as const, item: { ...item, usageLimit } }];
        }),
    );
}

/**
 * Continues a Chat on another model of its provider whose quota group still has room (issue #4339). With `compact`, the
 * 5-hour guard holds the Chat and the conversation is compacted first on the current model, whose cache is still warm,
 * with the reserve the guard kept, so the new model writes a short summary into its cache instead of the whole
 * conversation. The compaction wait and subsequent model switch run in the background once `/compact` is delivered,
 * streaming progress on `snapshot.modelSwitch`, so Mobile requests never time out while compaction runs for minutes. A
 * compaction that fails or times out still switches: compaction only saves the new model's quota. The Chat then
 * switches models and, when the usage limit or the guard cut a turn short, picks the work up with a hidden prompt;
 * queued messages continue it themselves instead.
 */
export async function continueChatWithModel(
    host: ChatModelSwitchHost,
    terminalId: string,
    { model, turnId, compact }: ChatModelSwitchRequest,
): Promise<void> {
    const { states, usage } = host;
    const now = host.now ?? Date.now;
    const snapshot = states.open(terminalId).projection.snapshot;
    if (snapshot.activeTurnId || snapshot.operation === 'compacting' || snapshot.modelSwitch)
        throw new CaxriError('CONFLICT', 'Wait for the current turn to finish first');
    if (snapshot.model === model)
        throw new CaxriError('VALIDATION', 'This Chat already runs on that model');
    const target = snapshot.models?.find((candidate) => candidate.id === model);
    if (!target) throw new CaxriError('VALIDATION', 'This Chat cannot switch to that model');
    if (turnId !== undefined) {
        const notice = snapshot.items.find((item) => item.id === `${turnId}:error`);
        if (notice?.type !== 'notice' || !notice.usageLimit)
            throw new CaxriError(
                'CONFLICT',
                'This Chat has no used-up usage limit to continue from',
            );
    }
    if (compact && usage.view(terminalId)?.window !== 'session')
        throw new CaxriError('CONFLICT', 'The 5-hour usage guard is not holding this Chat');
    usage.assertModel(terminalId, model);
    const lastTurn = snapshot.turns.at(-1);
    const wasCutShort =
        turnId !== undefined ||
        (lastTurn?.status === 'interrupted' && lastTurn.stoppedBy === 'usageGuard');
    const shouldContinue = wasCutShort && agentChatPendingKnownQueueLength(snapshot) === 0;
    const startedAt = now();
    const targetModelLabel = target.displayName;
    let compaction: 'completed' | 'failed' | 'interrupted' | 'timeout' | 'skipped' = 'skipped';
    const log = (outcome: 'switched' | 'failed', code: string | null) =>
        host.logger.write(
            outcome === 'failed' ? 'warn' : 'info',
            logEventCatalog.usage.modelSwitch,
            {
                fields: {
                    terminalId,
                    trigger: compact ? 'usageGuard' : 'usageLimit',
                    outcome,
                    compaction,
                    continued: shouldContinue,
                    code,
                    durationMs: now() - startedAt,
                },
            },
        );
    const finishSwitch = async (): Promise<void> => {
        setModelSwitchState(states, terminalId, {
            targetModel: model,
            ...(targetModelLabel && { targetModelLabel }),
            phase: 'switching',
            startedAt,
        });
        await host.configure(terminalId, { model });
        dropSwitchOffers(states, terminalId);
        if (shouldContinue)
            await host.deliver(terminalId, async (session, state) => {
                // A message sent meanwhile already continues the Chat.
                if (state.projection.snapshot.activeTurnId) return;
                await session.continueAfterUsageLimit?.('modelSwitch');
            });
    };

    if (compact) {
        setModelSwitchState(states, terminalId, {
            targetModel: model,
            ...(targetModelLabel && { targetModelLabel }),
            phase: 'compacting',
            startedAt,
        });
        try {
            // The click is the user's input: it ends the Chat's wait for the limit to reset, as a message would.
            states.usageLimitWaits?.cancel(terminalId, 'userInput');
            host.observeHumanInput(terminalId);
            await host.deliver(terminalId, (session, state) =>
                queueActions.deliverChatCommand(session, state, 'compact', undefined),
            );
        } catch (error) {
            setModelSwitchState(states, terminalId, null);
            log('failed', toWireError(error).code);
            throw error;
        }
        // Compaction can take several minutes; return once `/compact` is delivered so Clients do not hit RPC timeouts.
        void (async () => {
            try {
                compaction = await compactionOutcome(
                    () => states.get(terminalId)?.projection.snapshot,
                    now,
                );
                if (!states.get(terminalId)) return;
                if (compaction === 'interrupted') {
                    log('failed', 'CANCELLED');
                    return;
                }
                await finishSwitch();
                log('switched', null);
            } catch (error) {
                const wireError = toWireError(error);
                log('failed', wireError.code);
                if (states.get(terminalId)) {
                    states.apply(terminalId, [
                        {
                            op: 'upsertItem',
                            item: {
                                id: `model-switch:${startedAt}:error`,
                                type: 'notice',
                                kind: 'error',
                                message: wireError.message,
                            },
                        },
                    ]);
                }
            } finally {
                setModelSwitchState(states, terminalId, null);
            }
        })();
        return;
    }

    setModelSwitchState(states, terminalId, {
        targetModel: model,
        ...(targetModelLabel && { targetModelLabel }),
        phase: 'switching',
        startedAt,
    });
    try {
        // The click is the user's input: it ends the Chat's wait for the limit to reset, as a message would.
        states.usageLimitWaits?.cancel(terminalId, 'userInput');
        host.observeHumanInput(terminalId);
        await finishSwitch();
    } catch (error) {
        log('failed', toWireError(error).code);
        throw error;
    } finally {
        setModelSwitchState(states, terminalId, null);
    }
    log('switched', null);
}
