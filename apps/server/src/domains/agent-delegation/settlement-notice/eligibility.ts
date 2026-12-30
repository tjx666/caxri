import type {
    CaxriBotRowReader,
    CaxriDatabase,
    StoredAgentDelegation,
    StoredDelegationNotice,
} from '../../db';
import { caxriBotTerminal } from '../../db';
import { isSameCallerConversation } from '../ownership';
import type { NoticeReason } from './contract';

/**
 * Why a task's caller is never sent a notice.
 */
export type IneligibleReason = 'external' | 'bot' | 'handoff' | 'independent';

/**
 * The managed Agent launch that delegated a task, which is the only recipient of its notices.
 */
export interface NoticeCaller {
    terminalId: string;
    launchId: string;
}

/**
 * Who a task's notices go to, or why nobody. Only a managed Agent (a Chat or a PTY, with a known Terminal and launch)
 * is notified: an external delegation client, the owner's CLI, and Desktop have no Terminal to write to and read the
 * task through queries. Caxri Bot keeps its own notifier, and a `handoff` Session is one its creator gave up and an
 * `independent` Session one it started for its own task, so its creator waits for neither.
 */
export function noticeCallerOf(
    database: Pick<CaxriDatabase, 'getSession'> & CaxriBotRowReader,
    record: StoredAgentDelegation,
): NoticeCaller | { reason: IneligibleReason } {
    const terminalId = record.receipt.callerTerminalId;
    const launchId = record.callerLaunchId;
    if (!terminalId || !launchId || record.principal.kind !== 'agent')
        return { reason: 'external' };
    // The constant-time reader: this runs for every task that becomes active.
    if (caxriBotTerminal(database)?.terminalId === terminalId) return { reason: 'bot' };
    const relation = database.getSession(record.receipt.sessionId)?.createdByRelation;
    if (relation === 'handoff' || relation === 'independent') return { reason: relation };
    return { terminalId, launchId };
}

/**
 * Whether a pending notice whose original caller launch was replaced may move to `liveLaunchId`, wait for the new PTY
 * launch to identify its conversation, or be dropped as `launch_changed`.
 *
 * Only `settled` notices may migrate across a caller restart: `question` and `approval` carry live-launch authority
 * that already escalates to the user, and `handback` is pinned to the grant's exact target launch.
 */
function noticeResumeVerdict(input: {
    database: Pick<CaxriDatabase, 'agentDelegations' | 'getTerminal'>;
    isChat: boolean;
    notice: Pick<StoredDelegationNotice, 'delegationId' | 'kind'>;
    ptySessionId?: string;
    terminalId: string;
}): 'retarget' | 'skip' | 'wait' {
    const { database, isChat, notice, ptySessionId, terminalId } = input;
    if (notice.kind !== 'settled') return 'skip';
    const record = database.agentDelegations.get(notice.delegationId);
    if (!record || !isSameCallerConversation(database as CaxriDatabase, record, terminalId))
        return 'skip';
    if (isChat) return 'retarget';
    // PTY Terminal rows persist the previous session ID across restarts; wait for the new launch's own hook proof.
    if (ptySessionId === undefined) return 'wait';
    return ptySessionId === record.callerConversationId ? 'retarget' : 'skip';
}

/**
 * Applies {@link noticeResumeVerdict} across a launch group's pending rows: retargets resumable `settled` notices to
 * `liveLaunchId`, defers waiting PTY notices until `maxAbsentMs`, and drops the rest.
 */
export function migrateLaunchGroupNotices(input: {
    database: Pick<CaxriDatabase, 'agentDelegations' | 'getTerminal'>;
    defer: (row: StoredDelegationNotice, reason: NoticeReason) => void;
    drop: (row: StoredDelegationNotice, reason: NoticeReason) => void;
    fromLaunchId: string;
    isChat: boolean;
    liveLaunchId: string;
    maxAbsentMs: number;
    now: number;
    ptySessionId?: string;
    rows: readonly StoredDelegationNotice[];
    terminalId: string;
}): { heldBack: boolean; retargeted: boolean } {
    let isRetargeted = false;
    let isHeldBack = false;
    for (const row of input.rows) {
        const action = noticeResumeVerdict({
            database: input.database,
            isChat: input.isChat,
            notice: row,
            ptySessionId: input.ptySessionId,
            terminalId: input.terminalId,
        });
        if (action === 'retarget') {
            if (
                input.database.agentDelegations.notices.retarget(
                    row.id,
                    input.fromLaunchId,
                    input.liveLaunchId,
                    input.now,
                )
            )
                isRetargeted = true;
        } else if (action === 'wait') {
            if (input.now - row.createdAt > input.maxAbsentMs) input.drop(row, 'caller_gone');
            else {
                isHeldBack = true;
                input.defer(row, 'paused');
            }
        } else input.drop(row, 'launch_changed');
    }
    return { heldBack: isHeldBack, retargeted: isRetargeted };
}

/**
 * Whether a restarted parent launch may receive a fresh hand-back grant for `anchor`. Chat callers rely on the resumed
 * conversation binding; PTY callers additionally require a lifecycle hook from the new launch proving the same native
 * conversation.
 */
export function canResumeParentForHandBack(input: {
    anchor: Pick<StoredAgentDelegation, 'callerConversationId'>;
    database: Pick<CaxriDatabase, 'getTerminal'>;
    isChat: boolean;
    ptySessionId?: string;
    terminalId: string;
}): boolean {
    const { anchor, database, isChat, ptySessionId, terminalId } = input;
    if (!isSameCallerConversation(database as CaxriDatabase, anchor, terminalId)) return false;
    return isChat ? true : ptySessionId === anchor.callerConversationId;
}

/**
 * Whether any active delegated task recorded for `terminalId` belongs to `liveLaunchId` (or, for a Chat caller, to a
 * resumed launch on the same native conversation). Prunes tasks whose Session was deleted.
 */
export function hasActiveHeldTask(input: {
    active: Map<string, string>;
    database: Pick<CaxriDatabase, 'agentDelegations' | 'getTerminal'>;
    isChat: boolean;
    liveLaunchId: string;
    terminalId: string;
}): boolean {
    const { active, database, isChat, liveLaunchId, terminalId } = input;
    for (const [id, recordedLaunch] of active) {
        const task = database.agentDelegations.get(id);
        if (!task) {
            active.delete(id);
            continue;
        }
        if (
            recordedLaunch === liveLaunchId ||
            (isChat && isSameCallerConversation(database as CaxriDatabase, task, terminalId))
        )
            return true;
    }
    return false;
}
