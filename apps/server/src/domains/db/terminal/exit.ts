import type { CaxriDatabaseConnection } from '../database-connection';
import { promoteLivePrimaryAgentSuccessor } from '../primary-agent-succession';
import {
    processExitActivityState,
    processExitAttention,
    sessionActivityReasonForAgentState,
} from '../session-policy';

/**
 * Records an Agent child-process exit on its Terminal and promotes a live successor when it was the Session's primary
 * Agent, inside the caller's transaction.
 */
export function applyAgentProcessExitState(
    database: CaxriDatabaseConnection,
    id: string,
    state: 'dead' | 'stopped',
): string | undefined {
    if (!database.terminals.get(id)) return;
    database.terminals.updateAgentProcessState(id, state);
    return promoteLivePrimaryAgentSuccessor(database, id);
}

/**
 * Records a real child-process exit and updates the owning Session's activity and attention inside the caller's
 * transaction.
 */
export function applyTerminalExitState(
    database: CaxriDatabaseConnection,
    id: string,
    state: 'dead' | 'stopped',
): string | undefined {
    const terminal = database.terminals.get(id);
    if (!terminal) return;
    database.terminals.updateState(id, state);
    if (!terminal.provider) return;
    const activityState = processExitActivityState(state);
    const activityReason = sessionActivityReasonForAgentState(activityState);
    const session = database.sessions.get(terminal.sessionId);
    return database.sessions.setActivityStateByPrimaryTerminal(
        id,
        activityState,
        activityReason,
        session && processExitAttention(session, activityState),
    )
        ? terminal.sessionId
        : undefined;
}
