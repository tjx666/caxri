import type { DelegationDetachReply } from '@caxri/protocol';
import { CaxriError } from '@caxri/protocol';

import type { CaxriDatabase } from '../../db';
import type { AgentDelegationService } from '../service';

/**
 * Permanently detaches a delegated or consult Session to a top-level Session.
 *
 * One-way: records `detachedAt` on the Session while keeping `createdBySessionId` and `createdByRelation` intact for
 * history and cost attribution. Invalidates pending hand-back grants, cancels any pending scheduled retries, and marks
 * active/unmarked tasks as taken over so waiting parents unblock immediately and future turns never report back.
 */
export function detachDelegationSession(
    host: {
        database: CaxriDatabase;
        service: Pick<
            AgentDelegationService,
            'handBacks' | 'interruptDetachedSession' | 'interruptTerminal' | 'retries'
        >;
        now?: () => number;
        onSessionDetached?: (sessionId: string) => void;
    },
    sessionId: string,
): DelegationDetachReply {
    const { database, service } = host;
    const session = database.getSession(sessionId);
    if (!session) throw new CaxriError('NOT_FOUND', 'Session no longer exists');
    if (session.createdByRelation !== 'delegated' && session.createdByRelation !== 'consult')
        throw new CaxriError(
            'CONFLICT',
            'Only a delegated or consult Session can be detached to top-level',
            { reason: 'not_delegated' },
        );
    if (session.detachedAt !== undefined)
        return { status: 'already_detached', detachedAt: session.detachedAt };
    const now = (host.now ?? Date.now)();
    if (!database.createdSessions.detach(sessionId, now)) {
        const stored = database.getSession(sessionId)?.detachedAt;
        return { status: 'already_detached', detachedAt: stored ?? now };
    }
    service.handBacks.invalidateSession(sessionId);
    const tasks = database.agentDelegations.forSession(sessionId);
    const terminalIds = new Set<string>();
    for (const terminal of database.listTerminals(sessionId)) terminalIds.add(terminal.id);
    for (const task of tasks) {
        service.retries.cancelScheduled(task.receipt.delegationId);
        if (task.receipt.terminalId) terminalIds.add(task.receipt.terminalId);
    }
    for (const terminalId of terminalIds) service.interruptTerminal(terminalId, true);
    // Any task without a Terminal yet (or still awaiting startup) is marked and settled through the service so
    // receipt observers, questions, approvals, history, and settlement notices all stay consistent.
    service.interruptDetachedSession(sessionId);
    host.onSessionDetached?.(sessionId);
    return { status: 'detached', detachedAt: now };
}
