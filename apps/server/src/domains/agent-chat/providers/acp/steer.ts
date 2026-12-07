import { turnEndedError, turnNotSteerableError } from '../../chat-provider';
import type { AcpActiveTurn, AcpDialect } from './dialect';

/**
 * Where a message sent to an ACP Chat goes: into the running turn (`steered`), or a new turn (`startTurn`). Call it
 * right after reading the active turn: it checks the turn and calls `steer` with no await in between, so the turn
 * cannot end in between.
 *
 * - A strict exact-turn steer (`exactTurnId`, a delegating Agent's redirect) reaches that turn or rejects. It never
 *   starts a turn: an agent without {@link AcpDialect.exactTurnSteer} refuses it as not steerable, and a turn that ended
 *   or was replaced refuses it as ended.
 * - Any other message steers a running turn when the agent can; an agent that cannot refuses it as not steerable, and the
 *   service queues it behind that turn instead. A turn that ended while the message was in flight lets it start the
 *   next turn.
 */
export async function routeAcpMessage(input: {
    dialect: Pick<AcpDialect, 'exactTurnSteer' | 'label'>;
    turn: AcpActiveTurn | undefined;
    exactTurnId: string | undefined;
    steer: ((turn: AcpActiveTurn) => Promise<'steered' | 'turnEnded'>) | undefined;
}): Promise<'steered' | 'startTurn'> {
    const { dialect, turn, exactTurnId, steer } = input;
    if (exactTurnId !== undefined) {
        if (!steer || !dialect.exactTurnSteer)
            throw turnNotSteerableError(`${dialect.label} cannot steer an exact turn`);
        if (turn?.id !== exactTurnId) throw turnEndedError();
        if ((await steer(turn)) !== 'steered') throw turnEndedError();
        return 'steered';
    }
    if (!turn) return 'startTurn';
    if (!steer) throw turnNotSteerableError(`${dialect.label} cannot add to a running turn`);
    return (await steer(turn)) === 'steered' ? 'steered' : 'startTurn';
}
