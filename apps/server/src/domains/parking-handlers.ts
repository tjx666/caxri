import type {
    AgentSessionOperation,
    FullStateChangeReason,
    Principal,
    SessionArchiveWorktreeChoice,
    SessionRestorePlacement,
} from '@caxri/protocol';
import { CaxriError, isTopLevelProject } from '@caxri/protocol';

import type { AgentChatService } from './agent-chat';
import { isCaxriBotCaller } from './agent-delegation';
import { assertAgentTitleLanguage } from './agents';
import { requireBotSession } from './bot';
import type { CaxriDatabase } from './db';
import type { DomainHandlers } from './domain-services';
import type { MobileTerminalMutationQueue } from './mobile';
import type { SessionRenameService } from './session';
import type { TerminalRestoreSupervisor, TerminalSuspensionService } from './terminal';
import type { ArchivedWorktreeCleanup } from './workbench';

export interface SessionParkingOptions {
    database: CaxriDatabase;
    /**
     * Removes an archived Session's worktree under `workbench.removeWorktreeOnArchive`. `session.archive` schedules the
     * removal; restoring a Session withdraws it.
     */
    archivedWorktrees?: Pick<ArchivedWorktreeCleanup, 'plan' | 'prepare' | 'schedule' | 'withdraw'>;
    agentChat: Pick<AgentChatService, 'closeSession'>;
    botRestores: Pick<TerminalRestoreSupervisor, 'cancelAll'>;
    mobileTerminalMutations: Pick<MobileTerminalMutationQueue, 'runProject' | 'runSessions'>;
    terminalRestores: Pick<TerminalRestoreSupervisor, 'cancel' | 'cancelAll' | 'settled'>;
    terminalSuspension: Pick<
        TerminalSuspensionService,
        'detachSession' | 'suspendSession' | 'terminateAll'
    >;
    evictSessions(sessionIds: readonly string[]): void;
    restoreSelection(): void;
    sendFullStateChange(reason: FullStateChangeReason): void;
}

/**
 * The runtime half of taking Sessions out of the Workbench, shared by `session.archive` and `project.hide` so neither
 * can leave a process behind that the other stops. The caller holds the Sessions' mutation lock and has already written
 * the durable mark. `cancel` fences only restores that have not reached PTY spawn, so the rest are awaited before
 * suspension looks for processes; a Host start still in flight after that is parked by
 * `TerminalSuspensionService.parkLaunch` once it lands. Live PTYs are suspended (they resume on selection) and live
 * Chats stopped, which is what the close prompt and Server Core's idle exit count.
 *
 * `session.unarchive` is atomic and takes no Session lock, so it can land while parking awaits. For `session.archive`
 * each Session's archived mark is therefore re-read after every await, and a Session the user already took back skips
 * the remaining steps. What the user sees: a Terminal suspended before the unarchive stays suspended and resumes when
 * the Session is selected (`restoreInterruptedTerminalsInBackground`); a Chat not yet closed keeps running; a Chat
 * already closed is forgotten, not detached, so the next read relaunches it on its bound Agent session.
 */
export async function parkSessions(
    options: SessionParkingOptions,
    sessionIds: readonly string[],
    reason: 'project.hide' | 'session.archive',
): Promise<void> {
    for (const sessionId of sessionIds) options.terminalRestores.cancel(sessionId);
    const isStillParked = (sessionId: string): boolean =>
        reason !== 'session.archive' || Boolean(options.database.getSession(sessionId)?.archivedAt);
    await Promise.all(
        sessionIds.map(async (sessionId) => {
            await options.terminalRestores.settled(sessionId);
            if (!isStillParked(sessionId)) return;
            await options.terminalSuspension.suspendSession(sessionId);
            if (!isStillParked(sessionId)) return;
            await options.agentChat.closeSession(sessionId);
        }),
    );
    /**
     * A parked Session has no viewer, so its Git trackers, metadata watchers, and snapshots would only hold resources
     * until restart. Unarchiving or adding the root again re-registers them on the next read.
     */
    options.evictSessions(sessionIds.filter(isStillParked));
    options.restoreSelection();
    options.sendFullStateChange(reason);
}

/**
 * Stops a Session's Agents as `detached`: its PTY Agents through the restart barrier and its live Chats, keeping every
 * record and bound Agent session. Shell tabs keep running. Selecting the Session does not relaunch them; only
 * `session.resume` (or Airplane Mode's exit) does. Shared by `session.detach` and Airplane Mode so both park the same
 * way under the Session lock.
 */
export function detachSessionAgents(
    options: Pick<
        SessionParkingOptions,
        'agentChat' | 'mobileTerminalMutations' | 'terminalRestores' | 'terminalSuspension'
    >,
    sessionId: string,
): Promise<void> {
    const { agentChat, mobileTerminalMutations, terminalRestores, terminalSuspension } = options;
    return mobileTerminalMutations.runSessions([sessionId], async () => {
        /**
         * A queued restore could relaunch the Agent right after it was handed over; drop it first. One already past PTY
         * spawn is awaited, as in `parkSessions`, so the detach finds its process. Any other Agent launch still in
         * flight is handed over by `detachSession` itself.
         */
        terminalRestores.cancel(sessionId);
        await terminalRestores.settled(sessionId);
        await terminalSuspension.detachSession(sessionId);
        // Durable like a detached PTY: a later read must not resume the conversation another client now holds.
        await agentChat.closeSession(sessionId, 'detached');
    });
}

/**
 * Archive and detach park a Session's live Terminals and Chats without deleting anything. An archived Session resumes
 * them when it is selected again; a detached one has handed its Agent Sessions to another client and takes them back
 * only through `session.resume`. Unarchiving returns Sessions to the list; their Terminals resume on selection.
 */
function createSessionParkingHandlers(
    options: SessionParkingOptions,
): Pick<
    DomainHandlers,
    | 'bot.session.archive'
    | 'session.archive'
    | 'session.archiveWorktreePlan'
    | 'session.detach'
    | 'session.unarchive'
    | 'session.unarchiveMany'
> {
    const { database, mobileTerminalMutations } = options;
    const unarchiveSessions = (
        sessionIds: readonly string[],
        placement: SessionRestorePlacement,
    ) => {
        const restored = database.unarchiveSessions(sessionIds, placement);
        options.archivedWorktrees?.withdraw(sessionIds);
        options.sendFullStateChange('session.unarchive');
        return restored;
    };
    /**
     * The worktree decision runs before the archive because the pull request owner stops tracking an archived Session;
     * the removal itself waits until parking has stopped every process working in that folder.
     */
    const archiveSession = (sessionId: string, worktree?: SessionArchiveWorktreeChoice) =>
        mobileTerminalMutations.runSessions([sessionId], async () => {
            const removal = await options.archivedWorktrees?.prepare(sessionId, worktree);
            const session = database.archiveSession(sessionId);
            await parkSessions(options, [sessionId], 'session.archive');
            // Unarchived while parking awaited: the Session is visible again, so its folder must stay.
            if (removal && database.getSession(sessionId)?.archivedAt)
                options.archivedWorktrees?.schedule(sessionId, removal);
            return session;
        });
    return {
        /**
         * The sidebar's archive, admitted only for a Session Caxri Bot created; see `requireBotSession`.
         */
        'bot.session.archive': async ({ sessionId }) => {
            requireBotSession(database, sessionId);
            await archiveSession(sessionId);
            return { sessionId };
        },
        'session.archive': ({ sessionId, worktree }) => archiveSession(sessionId, worktree),
        'session.archiveWorktreePlan': async ({ sessionId }) => {
            if (!database.getSession(sessionId))
                throw new CaxriError('NOT_FOUND', 'Session not found');
            return (await options.archivedWorktrees?.plan(sessionId)) ?? { worktree: null };
        },
        'session.detach': async ({ sessionId }) => {
            if (!database.getSession(sessionId))
                throw new CaxriError('NOT_FOUND', 'Session not found');
            await detachSessionAgents(options, sessionId);
            const session = database.getSession(sessionId);
            if (!session) throw new CaxriError('NOT_FOUND', 'Session not found');
            options.sendFullStateChange('session.detach');
            return session;
        },
        'session.unarchive': ({ placement, sessionId }) =>
            unarchiveSessions([sessionId], placement)[0],
        'session.unarchiveMany': ({ placement, sessionIds }) =>
            unarchiveSessions([...new Set(sessionIds)], placement),
    };
}

/**
 * Admits an Agent to manage a Session:
 *
 * - `rename` stays scoped to Sessions the caller's own Session created (`createdBySessionId`), so an Agent never replaces
 *   titles the user gave their own Sessions.
 * - `archive` and `unarchive` reach any other visible Session in a top-level Project, matching `agent.session.send`:
 *   archiving is reversible, and refusing the user's other Sessions blocked an Agent asked to tidy or migrate them. The
 *   caller's own Session is refused with `VALIDATION` because archiving it would park the calling Agent mid-turn.
 *
 * Caxri Bot is held to `requireBotSession` for every action: a Session it created but the user took back, or one the
 * user handed over, is the user's again even though its creator column still names Caxri Bot. That holds for any
 * Terminal in Caxri Bot's Session (a leftover one after Caxri Bot was recreated, say). Hiding a Project, or targeting a
 * worktree Project or Caxri Bot's hidden system Session, always fails as `NOT_FOUND`, so an Agent cannot probe outside
 * the visible top-level list.
 */
function authorizeAgentSessionManagement(
    database: CaxriDatabase,
    authority: { principal: Principal; callerTerminalId: string },
    sessionId: string,
    action: AgentSessionOperation['action'],
): void {
    const caller = database.getTerminal(authority.callerTerminalId);
    if (!caller || authority.principal.kind !== 'agent')
        throw new CaxriError('FORBIDDEN', 'Session management requires an authorized Agent');
    if (
        isCaxriBotCaller(database, authority) ||
        caller.sessionId === database.caxriBotRows()?.sessionId
    ) {
        requireBotSession(database, sessionId);
        return;
    }
    if ((action === 'archive' || action === 'unarchive') && caller.sessionId === sessionId)
        throw new CaxriError(
            'VALIDATION',
            action === 'archive'
                ? 'This is your own Session; archiving it would stop your Agent mid-turn'
                : 'This is your own Session; it is already open',
        );
    const session = database.getSession(sessionId);
    const project =
        session &&
        database.listVisibleProjects().find((candidate) => candidate.id === session.projectId);
    if (!session || !project || !isTopLevelProject(project))
        throw new CaxriError(
            'NOT_FOUND',
            action === 'rename' ? 'Session was not created by this Agent' : 'Session not found',
        );
    if (action === 'rename' && session.createdBySessionId !== caller.sessionId)
        throw new CaxriError('NOT_FOUND', 'Session was not created by this Agent');
}

/**
 * The user's Session rename and parking handlers, plus the Agent entry to the same operations. Terminate All is
 * composed with the Session maintenance slice, which records what a quit stops (`createSessionMaintenanceServices`). An
 * Agent goes through exactly the code the sidebar runs (provider title synchronization, Terminal parking, Chat
 * shutdown) after admission.
 */
export function createSessionHandlers(
    database: CaxriDatabase,
    parking: SessionParkingOptions,
    renames: Pick<SessionRenameService, 'rename'>,
): ReturnType<typeof createSessionParkingHandlers> &
    Pick<
        DomainHandlers,
        'agent.session.manageInternal' | 'session.rename' | 'session.updateState'
    > {
    const parkingHandlers = createSessionParkingHandlers(parking);
    return {
        ...parkingHandlers,
        'session.rename': ({ sessionId, title }, signal, finalizeDurably) =>
            renames.rename(sessionId, title, signal, finalizeDurably),
        'session.updateState': (state) => {
            database.updateSessionState(state, 'clientWrite');
            return database.getSessionState(state.sessionId);
        },
        'agent.session.manageInternal': async (
            { operation, sessionId, ...authority },
            signal,
            finalizeDurably,
        ) => {
            authorizeAgentSessionManagement(database, authority, sessionId, operation.action);
            if (operation.action === 'rename') {
                // Admission above already proved the caller Terminal exists.
                const callerSessionId = database.getTerminal(authority.callerTerminalId)!.sessionId;
                if (!isCaxriBotCaller(database, authority))
                    assertAgentTitleLanguage(
                        operation.title,
                        database.getSession(callerSessionId)?.title,
                    );
                await renames.rename(sessionId, operation.title, signal, finalizeDurably);
            } else if (operation.action === 'archive')
                await parkingHandlers['session.archive']({ sessionId });
            else await parkingHandlers['session.unarchive']({ sessionId, placement: 'top' });
            return { sessionId };
        },
    };
}

/**
 * Terminate and Close, and an explicit quit before `host.stop`: stops every running Terminal and Chat as `stopped`
 * while Server Core keeps its services, so a Workbench reopened on the same Server Core can launch, restart, restore,
 * and start Chats again. Queued restores are fenced first so none relaunches a process afterward. Chats close only once
 * `terminateAll` has settled every launch in flight: a Chat restart or a switch to Chat runs inside such a launch, and
 * `closeSession` stops only the Chats that already exist when it runs. A quit's terminal shutdown is the `host.stop`
 * that follows, not this.
 */
export function createTerminateAllHandler(
    options: SessionParkingOptions,
): Pick<DomainHandlers, 'terminal.terminateAll'> {
    const { agentChat, botRestores, database, terminalRestores, terminalSuspension } = options;
    return {
        'terminal.terminateAll': async (parameters) => {
            terminalRestores.cancelAll();
            botRestores.cancelAll();
            await terminalSuspension.terminateAll();
            const sessionIds = new Set(database.listTerminals().map(({ sessionId }) => sessionId));
            // Stopping Server Core for an update or explicit quit exits the host immediately afterward, so durable
            // usage-limit waits must stay in `app_state` for the next startup to resume.
            const closeReason =
                parameters.reason === 'serverStop' || parameters.reason === 'update'
                    ? 'serverStop'
                    : 'closed';
            await Promise.all(
                [...sessionIds].map((sessionId) => agentChat.closeSession(sessionId, closeReason)),
            );
            return null;
        },
    };
}
