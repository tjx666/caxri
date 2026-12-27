import type { MethodResult, ProjectRecord, SessionPullRequest } from '@caxri/protocol';
import { SESSION_MARK_DONE_BATCH_MAX } from '@caxri/protocol';

import type { SessionMruShortcutInvocation } from '../../commands/registry';
import { translate } from '../../i18n';
import { caxri } from '../../lib/caxri';
import { sessionsByEnvironment } from '../../lib/environment-routing';
import { openExternalUrl } from '../../lib/external-link';
import { caxriQueryKey, queryClient } from '../../queries/client';
import { getBootstrap, getSelectedSession, selectSelectedProject } from '../../stores/selectors';
import { registerSessionCommandConvergence } from '../../stores/session-command-convergence';
import { pushToast, tryCommand } from '../../stores/toasts';
import { refreshWorkbench, showSessionTitle } from '../../stores/workbench';
import { noteSessionSelection } from '../../stores/workbench-environments';
import {
    beginPendingSessionTitle,
    settlePendingSessionTitle,
} from '../../stores/workbench-session-titles';
import { prefetchSessionAgentChats } from '../agent-chat/agent-chat-client';
import { cachedHumanControlledSessionIds } from '../delegation/delegation-feed-cache';
import { recordSessionSwitchLatency } from '../performance-monitor/collector';
import {
    firstSessionOfProject,
    sidebarSessionOrder,
} from '../primary-sidebar/delegated/delegated-order';
import { beginRendererPerformanceRequest } from '../renderer-performance/controller';
import { beginSessionSwitchTiming } from '../renderer-performance/jank-monitor';
import { findPaneTabId, selectPaneTab } from '../workbench/pane-actions';
import { requestPinnedSessionReveal } from './pinned-session-reveal';
import { activeSessionsInSidebarOrder } from './session-activity-order';
import type { PendingSessionMruSelection } from './session-mru-switcher-state';
import {
    resolveSessionMruNavigation,
    useSessionMruSwitcherStore,
} from './session-mru-switcher-state';
import type { SessionNavigationDirection } from './session-navigation-history';
import { useSessionNavigationHistoryStore } from './session-navigation-history';

const mruNavigationState: { pendingSelection?: PendingSessionMruSelection } = {};

/**
 * At most one `session.select` round trip is outstanding per window. The Server runs selections one after another on
 * the ordered lane, so a burst of clicks under load would otherwise replay every intermediate Session, each with its
 * own full snapshot, before the one the user stopped on. A selection that arrives while another is in flight waits for
 * it, and only the newest waiter is sent; the ones it overtook settle as not selected without reaching the Server.
 */
const selectionDispatch: { generation: number; inFlight?: Promise<void> } = { generation: 0 };

/**
 * Waits for the outstanding selection and claims the slot. Resolves to a release callback, or to nothing when a newer
 * selection superseded this one while it waited. The check and the claim run in the same continuation, so two waiters
 * that wake together cannot both send.
 */
async function claimSelectionDispatch(): Promise<(() => void) | undefined> {
    const generation = ++selectionDispatch.generation;
    while (selectionDispatch.inFlight) {
        // Each pass waits for whichever selection holds the slot now, so the waits are sequential by design.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- see above
        await selectionDispatch.inFlight; // eslint-disable-line no-await-in-loop -- see above
        if (generation !== selectionDispatch.generation) return undefined;
    }
    const slot = Promise.withResolvers<void>();
    selectionDispatch.inFlight = slot.promise;
    return () => {
        if (selectionDispatch.inFlight !== slot.promise) return;
        // Cleared before waking the waiters, so the newest one finds the slot free.
        selectionDispatch.inFlight = undefined;
        slot.resolve();
    };
}

/**
 * Sends one selection once it holds the dispatch slot, or settles as not selected when a newer one overtook it.
 */
async function didRequestSelection(sessionId: string): Promise<boolean> {
    const releaseDispatch = await claimSelectionDispatch();
    // Superseded before it was sent: nothing was registered or timed, and the newer selection reports the outcome.
    if (!releaseDispatch) return false;
    try {
        return await didSendSelection(sessionId, releaseDispatch);
    } finally {
        // Normally already released when the reply arrived; this covers a throw before the request went out, which
        // would otherwise leave every later click waiting on the slot. Releasing twice is a no-op.
        releaseDispatch();
    }
}

/**
 * `session.select` publishes a full `state.changed` event before returning its result. That event is the convergence
 * path; register before sending so delayed Preload event replay still settles history after the event-driven snapshot,
 * without queueing a second full `app.bootstrap` behind it.
 */
async function didSendSelection(sessionId: string, releaseDispatch: () => void): Promise<boolean> {
    const convergence = registerSessionCommandConvergence('session.select');
    const startedAtMs = performance.now();
    const finishPerformanceRequest = beginRendererPerformanceRequest('session.select');
    const switchTiming = beginSessionSwitchTiming();
    noteSessionSelection(sessionId);
    prefetchSessionAgentChats(getBootstrap(), sessionId);
    const selected = await tryCommand(translate('session.errors.selectFailed'), async () => {
        try {
            return await caxri.request('session.select', { sessionId });
        } finally {
            releaseDispatch();
            finishPerformanceRequest();
            switchTiming.replied();
        }
    });
    if (selected === undefined) {
        switchTiming.abandon();
        convergence.cancel();
        return false;
    }
    await convergence.promise;
    switchTiming.converged();
    recordSessionSwitchLatency(performance.now() - startedAtMs);
    // Another window owns the Session: the Server activated it there and left this window as it was, so there is no
    // selection here to record in the visit history.
    return selected.ownerWindowKey === undefined;
}

/**
 * Every Session selection the Renderer issues, history navigation aside, reports itself to the visit history. Leaving
 * that to the observed Workbench snapshot cannot work: the snapshot carries no attribution, so a selection that races a
 * history navigation is indistinguishable from that navigation's own echo.
 */
async function didRequestSessionSelection(sessionId: string): Promise<boolean> {
    useSessionNavigationHistoryStore.getState().beginSelection();
    const selected = await didRequestSelection(sessionId);
    useSessionNavigationHistoryStore.getState().settleSelection(sessionId, selected);
    return selected;
}

export async function didSelectSession(sessionId: string): Promise<boolean> {
    delete mruNavigationState.pendingSelection;
    return didRequestSessionSelection(sessionId);
}

/**
 * A Session row's click or `Space`. An unselected row selects its Session. The selected row has nothing left to select,
 * so the same gesture brings the Session's Primary Agent tab back to the front: after the user opens a file over the
 * Agent's Chat or Terminal, the row they already know is the way back to the conversation.
 */
export function activateSessionRow(sessionId: string): void {
    const bootstrap = getBootstrap();
    if (bootstrap?.selectedSessionId !== sessionId) {
        // Fire-and-forget: `didSelectSession` funnels its own failures into a toast via `tryCommand`.
        void didSelectSession(sessionId);
        return;
    }
    const terminalId = bootstrap.sessions.find(
        (session) => session.id === sessionId,
    )?.primaryAgentTerminalId;
    const tabId = terminalId ? findPaneTabId({ kind: 'terminal', terminalId }) : undefined;
    if (tabId) selectPaneTab(tabId);
}

/**
 * "Open" for a Session row's activation gesture. Double-click opens the thing under the pointer in Finder, in the VS
 * Code explorer, and on this app's own Workbench tab strip, so a Session row must not spend that gesture on rename;
 * rename stays on the row's context menu and its Enter key.
 *
 * A Session owns the entire Workbench, so opening one is selecting it; there is no second surface to raise. A row that
 * is already selected is therefore already open, and re-issuing `session.select` for it would push a redundant
 * selection into the visit history for a gesture that changed nothing.
 */
export function openSession(sessionId: string): void {
    if (getBootstrap()?.selectedSessionId === sessionId) return;
    // Fire-and-forget: `didSelectSession` funnels its own failures into a toast via `tryCommand`.
    void didSelectSession(sessionId);
}

/**
 * Records the logical selection synchronously so another quick-toggle can reverse direction before Server's full
 * snapshot refresh completes. Server remains authoritative: the pending link disappears when its refreshed selected
 * Session arrives, and a failed request or any ordinary Session selection clears it.
 */
function selectMruSession(sessionId: string): void {
    const bootstrap = getBootstrap();
    if (!bootstrap) return;
    const navigation = resolveSessionMruNavigation(
        bootstrap.sessions,
        bootstrap.selectedSessionId,
        mruNavigationState.pendingSelection,
    );
    const previousSessionId = navigation.selectedSessionId;
    if (!previousSessionId || previousSessionId === sessionId) return;
    mruNavigationState.pendingSelection = { currentSessionId: sessionId, previousSessionId };
    // Fire-and-forget: the request funnels failures into a toast and completion only reconciles optimistic MRU data.
    void didRequestSessionSelection(sessionId).then((selected) => {
        if (mruNavigationState.pendingSelection?.currentSessionId !== sessionId) return;
        if (!selected || getBootstrap()?.selectedSessionId === sessionId)
            delete mruNavigationState.pendingSelection;
    });
}

export function selectProject(projectId: string): void {
    const bootstrap = getBootstrap();
    const session = bootstrap
        ? firstSessionOfProject(
              sidebarSessionOrder(
                  bootstrap.projects,
                  bootstrap.sessions,
                  getSelectedSession()?.id,
                  cachedHumanControlledSessionIds(),
              ),
              projectId,
          )
        : undefined;
    // Fire-and-forget: `didSelectSession` funnels its own failures into a toast via `tryCommand`.
    if (session) void didSelectSession(session.id);
}

export async function didReorderProject(projectId: string, targetIndex: number): Promise<boolean> {
    const reordered = await tryCommand(translate('session.errors.reorderProjectFailed'), () =>
        caxri.request('project.reorder', { projectId, targetIndex }),
    );
    return reordered !== undefined;
}

export async function didReorderSession(
    sessionId: string,
    anchorSessionId: string,
    placement: 'before' | 'after',
): Promise<boolean> {
    const convergence = registerSessionCommandConvergence('session.reorder');
    const reordered = await tryCommand(translate('session.errors.reorderSessionFailed'), () =>
        caxri.request('session.reorder', { sessionId, anchorSessionId, placement }),
    );
    if (reordered === undefined) {
        convergence.cancel();
        return false;
    }
    await convergence.promise;
    return true;
}

/**
 * Reorders the Pinned group. Separate from `didReorderSession` because the two move the same Session in two different
 * lists: this one writes the Pinned order and leaves the Session exactly where it is inside its own Project group.
 */
export async function didReorderPinnedSession(
    sessionId: string,
    anchorSessionId: string,
    placement: 'before' | 'after',
): Promise<boolean> {
    const convergence = registerSessionCommandConvergence('session.reorderPinned');
    const reordered = await tryCommand(translate('session.errors.reorderPinnedFailed'), () =>
        caxri.request('session.reorderPinned', { sessionId, anchorSessionId, placement }),
    );
    if (reordered === undefined) {
        convergence.cancel();
        return false;
    }
    await convergence.promise;
    return true;
}

/**
 * Pins or unpins one Session. No toast: unlike archiving, the result is a row appearing or disappearing at the top of
 * the Primary Side Bar, which the user is looking at and can reverse with the same control they just used. A pin also
 * asks the sidebar to reveal the row and announce it (`requestPinnedSessionReveal`), because the new row joins the end
 * of the Pinned order and can land below the group's window, where nothing on screen would show it happened.
 */
export function setSessionPinned(sessionId: string, shouldPin: boolean): void {
    // Fire-and-forget: `tryCommand` funnels its own failures into a toast.
    void tryCommand(
        translate(shouldPin ? 'session.errors.pinFailed' : 'session.errors.unpinFailed'),
        () => caxri.request('session.setPinned', { sessionId, pinned: shouldPin }),
        { refresh: refreshWorkbench },
    ).then((pinned) => {
        if (shouldPin && pinned) requestPinnedSessionReveal(sessionId);
    });
}

/**
 * Acknowledges one attention generation. Rejection is the caller's to handle: the same generation stays unread on the
 * Server, so the next focus or visibility event can retry it without the Renderer tracking anything of its own.
 */
export async function markSessionRead(
    sessionId: string,
    attentionGeneration: number,
): Promise<void> {
    await caxri.request('session.markRead', { sessionId, attentionGeneration });
}

/**
 * Resolves one attention generation as Done: the Session leaves Needs attention even though it may have been read long
 * ago. Rejection is the caller's to handle; the Server keeps the Session pending, so the user can retry. Resolves
 * `false` when the Server did not apply it (a newer Agent turn superseded the generation), so the Session is still
 * pending.
 */
export async function didMarkSessionDone(
    sessionId: string,
    attentionGeneration: number,
): Promise<boolean> {
    const result = await caxri.request('session.markDone', { sessionId, attentionGeneration });
    return result.resolved;
}

/**
 * One Session to resolve, at the attention generation the Client showed.
 */
interface MarkDoneEntry {
    attentionGeneration: number;
    sessionId: string;
}

interface MarkDoneRequest {
    environmentId: string | undefined;
    sessions: MarkDoneEntry[];
}

/**
 * Splits a Mark as Done batch by owning machine and into `session.markDoneMany`-sized chunks, so every Server gets the
 * Sessions it owns and no request exceeds {@link SESSION_MARK_DONE_BATCH_MAX}.
 */
export function markDoneRequests(
    entries: readonly MarkDoneEntry[],
    environmentGroups: ReturnType<typeof sessionsByEnvironment>,
): MarkDoneRequest[] {
    const generations = new Map(
        entries.map((entry) => [entry.sessionId, entry.attentionGeneration]),
    );
    return environmentGroups.flatMap(([environmentId, sessionIds]) => {
        const sessions = sessionIds.map((sessionId) => ({
            sessionId,
            attentionGeneration: generations.get(sessionId) ?? 0,
        }));
        const requests: MarkDoneRequest[] = [];
        for (let start = 0; start < sessions.length; start += SESSION_MARK_DONE_BATCH_MAX)
            requests.push({
                environmentId,
                sessions: sessions.slice(start, start + SESSION_MARK_DONE_BATCH_MAX),
            });
        return requests;
    });
}

/**
 * Resolves many attention generations as Done in as few requests as the batch limit allows. Resolves to the number the
 * Servers actually resolved: a Session whose newer Agent turn superseded the shown generation stays pending. Rejection
 * is the caller's to handle.
 */
export async function markSessionsDone(entries: readonly MarkDoneEntry[]): Promise<number> {
    const requests = markDoneRequests(
        entries,
        sessionsByEnvironment(entries.map((entry) => entry.sessionId)),
    );
    const results = await Promise.all(
        requests.map(({ environmentId, sessions }) =>
            caxri.in(environmentId).request('session.markDoneMany', { sessions }),
        ),
    );
    return results.reduce((total, result) => total + result.resolvedSessionIds.length, 0);
}

/**
 * The Server sweep owns delivery-CLI pacing per Session; the PrimarySidebar poll only asks for the latest projection at
 * this cadence, and the `sessionPullRequests.changed` event refetches early when a sweep changes something. The palette
 * uses the same number as its `staleTime`, so a hidden sidebar still leaves the palette self-refreshing at that rate.
 */
export const SESSION_PULL_REQUESTS_REFETCH_INTERVAL_MS = 60_000;

/**
 * The Session's pull request as the PrimarySidebar last learned it. Read from the shared query cache rather than
 * refetched: the sidebar polls `session.pullRequests` for every row, so the palette and row menu answer from the same
 * snapshot the glyph is drawn from and never race a second lookup against it.
 */
function cachedSessionPullRequest(sessionId: string): SessionPullRequest | undefined {
    return queryClient.getQueryData<MethodResult<'session.pullRequests'>>(
        caxriQueryKey('session.pullRequests', undefined),
    )?.pullRequests[sessionId];
}

/**
 * Keyboard-reachable route to the pull request the hover card links. The card is a non-modal preview that never
 * receives focus: Tab from the row leaves the sidebar, so the row menu and the palette own this entry.
 */
export function openSessionPullRequest(pullRequest: Pick<SessionPullRequest, 'url'>): void {
    // Fire-and-forget: `openExternalUrl` reports its own failure through the toast.
    void openExternalUrl(pullRequest.url, (message) => pushToast('error', message));
}

export function openSelectedSessionPullRequest(): void {
    const session = getSelectedSession();
    const pullRequest = session && cachedSessionPullRequest(session.id);
    if (pullRequest) openSessionPullRequest(pullRequest);
}

/**
 * The new name shows at once: a Claude rename waits seconds for the provider CLI before the Server commits it. When the
 * newest rename fails, the previous name comes back alongside the failure toast.
 */
export async function didRenameSession(sessionId: string, title: string): Promise<boolean> {
    const currentTitle = getBootstrap()?.sessions.find(({ id }) => id === sessionId)?.title;
    const attempt = beginPendingSessionTitle(sessionId, title, currentTitle ?? title);
    showSessionTitle(sessionId, title);
    const renamed = await tryCommand(
        translate('session.errors.renameFailed'),
        () => caxri.request('session.rename', { sessionId, title }),
        { refresh: refreshWorkbench },
    );
    const restoredTitle = settlePendingSessionTitle(sessionId, attempt, renamed !== undefined);
    if (restoredTitle !== undefined) {
        showSessionTitle(sessionId, restoredTitle);
        await refreshWorkbench();
    }
    return renamed !== undefined;
}

export function openSelectedProjectInExternalEditor(): void {
    const bootstrap = getBootstrap();
    const project = selectSelectedProject(bootstrap);
    if (!bootstrap || !project) return;
    const session = getSelectedSession();
    openProjectInExternalEditor(
        project,
        session?.projectId === project.id ? session.id : undefined,
    );
}

export function openProjectInExternalEditor(
    project: Pick<ProjectRecord, 'id' | 'rootPath'>,
    sessionId?: string,
): void {
    /**
     * A Session row is grouped under its owning Project, while its Files/Editor/Git root may be a linked Workbench
     * Project. Resolve the target from that Session binding so Server Core authorizes the same root it uses for the
     * request; sending the owner root with a worktree Session is rejected as outside the selected Project root.
     */
    const bootstrap = getBootstrap();
    const session = sessionId
        ? bootstrap?.sessions.find((candidate) => candidate.id === sessionId)
        : undefined;
    const workbenchProject = session
        ? bootstrap?.projects.find((candidate) => candidate.id === session.workbenchRootProjectId)
        : undefined;
    const targetProject = workbenchProject ?? project;
    // Fire-and-forget: `tryCommand` funnels the request's own failure into a toast internally.
    void tryCommand(translate('session.errors.openInEditorFailed'), () =>
        sessionId === undefined
            ? caxri.request('project.openRoot', { projectId: project.id, application: 'editor' })
            : caxri.request('project.openInEditor', {
                  path: targetProject.rootPath,
                  sessionId,
              }),
    );
}

export function deleteSession(sessionId: string): void {
    // Fire-and-forget: `tryCommand` funnels the request's own failure into a toast internally.
    void tryCommand(translate('session.errors.deleteFailed'), async () => {
        const result = await caxri.request('session.delete', { sessionId });
        if ('canceled' in result) return;
        // Per-Session Renderer state is released by `useDepartedSessionCleanup` once the refreshed list drops the Session.
        await refreshWorkbench();
    });
}

/**
 * Bulk deletion from the Archived Sessions manager. Desktop Main shows one native confirmation for the whole batch, so
 * a canceled result means nothing was deleted.
 */
export function deleteSessions(sessionIds: readonly string[]): void {
    if (sessionIds.length === 0) return;
    // Fire-and-forget: `tryCommand` funnels the request's own failure into a toast internally.
    void tryCommand(translate('session.errors.deleteFailed'), async () => {
        const deleted: string[] = [];
        try {
            // One machine at a time, each with its own confirmation; canceling one stops the rest.
            for (const [environmentId, ids] of sessionsByEnvironment(sessionIds)) {
                // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one confirmation at a time
                const result = await caxri // eslint-disable-line no-await-in-loop -- see above
                    .in(environmentId)
                    .request('session.deleteMany', { sessionIds: ids });
                if ('canceled' in result) break;
                deleted.push(...ids);
            }
        } finally {
            if (deleted.length > 0) {
                // Per-Session Renderer state is released by `useDepartedSessionCleanup` once the refreshed list drops the Session.
                await refreshWorkbench();
            }
        }
    });
}

export function deleteSelectedSession(): void {
    const session = getSelectedSession();
    if (!session) return;
    deleteSession(session.id);
}

/**
 * Moves a live Terminal (its PTY untouched) into a brand-new Session under the same Project, then switches to it,
 * analogous to a browser "move tab to new window". The Server already selects the new Session as part of the same
 * operation, so the post-command bootstrap refresh is all that is needed to reflect the switch, matching
 * `session.create`'s flow. The only-tab constraint is repeated at this request boundary so an accessibility or
 * synthetic activation of a disabled menu item cannot reach the Server.
 */
export function moveTerminalToNewSession(terminalId: string, isOnlyWorkTab = false): void {
    if (isOnlyWorkTab) return;
    // Fire-and-forget: `tryCommand` funnels the request's own failure into a toast internally.
    void tryCommand(
        translate('session.errors.moveToNewSessionFailed'),
        () => caxri.request('terminal.moveToNewSession', { terminalId }),
        { refresh: refreshWorkbench },
    );
}

export function selectAdjacentSession(delta: 1 | -1): void {
    const bootstrap = getBootstrap();
    if (!bootstrap) return;
    // Steps through the rows the sidebar shows: a consult hidden under its creator is skipped, unless it is selected.
    const activeSessions = activeSessionsInSidebarOrder(bootstrap.projects, bootstrap.sessions, {
        humanControlledSessionIds: cachedHumanControlledSessionIds(),
        navigableOnly: true,
        selectedSessionId: getSelectedSession()?.id,
    });
    if (activeSessions.length === 0) return;
    const selectedIndex = activeSessions.findIndex(
        (session) => session.id === getSelectedSession()?.id,
    );
    if (selectedIndex === -1) return;
    const next =
        activeSessions[(selectedIndex + delta + activeSessions.length) % activeSessions.length];
    // Fire-and-forget: `didSelectSession` funnels its own failures into a toast via `tryCommand`.
    void didSelectSession(next.id);
}

export function switchMruSession(invocation?: SessionMruShortcutInvocation): void {
    const bootstrap = getBootstrap();
    if (!bootstrap) return;
    const navigation = resolveSessionMruNavigation(
        bootstrap.sessions,
        bootstrap.selectedSessionId,
        mruNavigationState.pendingSelection,
    );
    mruNavigationState.pendingSelection = navigation.pendingSelection;
    const immediateSessionId = useSessionMruSwitcherStore
        .getState()
        .beginOrCycle(navigation.candidateIds, invocation);
    // A command-palette invocation, or a binding with no held modifier, is a one-shot jump to the previous Session.
    if (immediateSessionId) selectMruSession(immediateSessionId);
}

/**
 * Walks the Session visit history, browser-style. The history stack is device-local and in-memory: it describes this
 * window's navigation, not persisted Session state, so a relaunch legitimately starts with an empty stack.
 */
export function navigateSessionHistory(direction: SessionNavigationDirection): void {
    const request = useSessionNavigationHistoryStore.getState().request(direction);
    if (!request) return;
    delete mruNavigationState.pendingSelection;
    // Fire-and-forget: `didRequestSelection` funnels its own failures into a toast via `tryCommand`; the only thing
    // left to do here is report the outcome back, so the history moves only for a navigation that actually happened.
    // The request already registered itself with the history, which is why this does not go through
    // `didRequestSessionSelection`.
    void didRequestSelection(request.target).then((selected) => {
        const history = useSessionNavigationHistoryStore.getState();
        if (selected) history.confirm(request);
        else history.abandon(request);
    });
}

export function canNavigateSessionHistory(direction: SessionNavigationDirection): boolean {
    const history = useSessionNavigationHistoryStore.getState();
    return direction === 'back' ? history.canGoBack : history.canGoForward;
}

export function commitMruSession(): void {
    const state = useSessionMruSwitcherStore.getState();
    const sessions = getBootstrap()?.sessions ?? [];
    const availableCandidateIds = state.candidateIds.filter((id) =>
        sessions.some((session) => session.id === id && session.archivedAt === undefined),
    );
    const sessionId = state.commit(availableCandidateIds);
    if (sessionId) selectMruSession(sessionId);
}
