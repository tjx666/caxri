import type { AgentDelegationReceipt, ServerEvent } from '@caxri/protocol';

import type { CaxriBotRowReader, CaxriDatabase } from '../../db';
import { noticeCallerOf } from './eligibility';

/**
 * Tracks how many delegations each delegating Terminal still waits on, added to the live `backgroundTaskCount` Terminal
 * field. An Agent that delegated a review or a second opinion usually ends its turn and is woken again by the
 * settlement notice; the consult Session that runs the task takes no sidebar row, so without this the host read as idle
 * once its reply was read (issue #4287). Clients are told only when a Terminal's number moves.
 *
 * Counts are recomputed from the stored active tasks rather than kept as a running tally: restart recovery settles
 * tasks without announcing them, and a recount cannot drift from the database the way increments could.
 */
export class DelegationCallerWaitCounts {
    private counts = new Map<string, number>();

    constructor(
        /**
         * The calling Terminal of every active task whose caller will be woken by its settlement, once per task.
         */
        private readonly waitingCallers: () => Iterable<string>,
        private readonly publish: (terminalId: string) => void,
    ) {}

    count(terminalId: string): number | undefined {
        return this.counts.get(terminalId);
    }

    /**
     * Another per-Terminal count with these waits added, `undefined` while the sum is zero (the Terminal field's
     * shape).
     */
    addedTo(other: { count(terminalId: string): number | undefined }): {
        count(terminalId: string): number | undefined;
    } {
        return {
            count: (terminalId) => {
                const total = (other.count(terminalId) ?? 0) + (this.count(terminalId) ?? 0);
                return total > 0 ? total : undefined;
            },
        };
    }

    /**
     * Applies one announced receipt change (a status transition, never a bookkeeping save). Every transition of a task
     * with a calling Terminal recounts, not only the one that starts or settles it: the Session relation that decides
     * whether its caller waits may be stored only after the task was admitted.
     */
    receiptChanged(receipt: AgentDelegationReceipt): void {
        if (receipt.callerTerminalId !== undefined) this.refresh();
    }

    /**
     * Recounts every Terminal and announces each one whose count moved. Called on every relevant receipt change, and
     * once unannounced after restart recovery: Clients read the records afresh when they connect, while one event per
     * waiting caller could overflow the bounded queue that holds startup events until the event journal opens.
     */
    refresh(isAnnounced = true): void {
        const next = new Map<string, number>();
        for (const terminalId of this.waitingCallers())
            next.set(terminalId, (next.get(terminalId) ?? 0) + 1);
        const previous = this.counts;
        this.counts = next;
        if (!isAnnounced) return;
        const terminalIds = new Set([...previous.keys(), ...next.keys()]);
        for (const terminalId of terminalIds)
            if (previous.get(terminalId) !== next.get(terminalId)) this.publish(terminalId);
    }
}

/**
 * The Server's counts: each change is announced as that Terminal's records change. The callers counted are a task's
 * managed Agent caller, the same recipient its settlement notice goes to (`noticeCallerOf`); an external client, Caxri
 * Bot, and the creator of a `handoff` or `independent` Session wait for nothing.
 */
export function createDelegationCallerWaitCounts(
    database: Pick<CaxriDatabase, 'agentDelegations' | 'getSession'> & CaxriBotRowReader,
    send: (event: ServerEvent) => void,
): DelegationCallerWaitCounts {
    return new DelegationCallerWaitCounts(
        () =>
            database.agentDelegations.active().flatMap((record) => {
                const caller = noticeCallerOf(database, record);
                return 'terminalId' in caller ? [caller.terminalId] : [];
            }),
        (terminalId) =>
            send({
                event: 'state.changed',
                payload: { kind: 'records', sessionIds: [], terminalIds: [terminalId] },
            }),
    );
}
