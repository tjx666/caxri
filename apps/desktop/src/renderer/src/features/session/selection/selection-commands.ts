import type { SessionMruShortcutInvocation } from '../../../commands/registry';
import { translate } from '../../../i18n';
import { caxri } from '../../../lib/caxri';
import { environmentOfSession } from '../../../lib/environment-routing';
import { getBootstrap, getSelectedSession } from '../../../stores/selectors';
import { registerSessionCommandConvergence } from '../../../stores/session-command-convergence';
import {
    beginOptimisticSessionSelection,
    canSelectSessionOptimistically,
    rollbackOptimisticSessionSelection,
} from '../../../stores/sync';
import { tryCommand } from '../../../stores/toasts';
import { useWorkbenchStore } from '../../../stores/workbench';
import { noteSessionSelection } from '../../../stores/workbench-environments';
import {
    prefetchSessionAgentChats,
    warmUncachedSessionAgentChats,
} from '../../agent-chat/agent-chat-client';
import { cachedHumanControlledSessionIds } from '../../delegation/delegation-feed-cache';
import { recordSessionSwitchLatency } from '../../performance-monitor/collector';
import {
    firstSessionOfProject,
    sidebarSessionOrder,
} from '../../primary-sidebar/delegated/delegated-order';
import { beginRendererPerformanceRequest } from '../../renderer-performance/controller';
import { beginSessionSwitchTiming } from '../../renderer-performance/jank-monitor';
import { findPaneTabId, selectPaneTab } from '../../workbench/pane-actions';
import { activeSessionsInSidebarOrder } from '../session-activity-order';
import type { PendingSessionMruSelection } from '../session-mru-switcher-state';
import {
    resolveSessionMruNavigation,
    useSessionMruSwitcherStore,
} from '../session-mru-switcher-state';
import type { SessionNavigationDirection } from '../session-navigation-history';
import { useSessionNavigationHistoryStore } from '../session-navigation-history';

const mruNavigationState: { pendingSelection?: PendingSessionMruSelection } = {};

/**
 * At most one `session.select` round trip is outstanding per window. The Server runs selections one after another on
 * the ordered lane, so a burst of clicks under load would otherwise replay every intermediate Session, each with its
 * own full snapshot, before the one the user stopped on. A selection that arrives while another is in flight waits for
 * it, and only the newest waiter is sent; the ones it overtook settle as not selected without reaching the Server.
 */
const selectionDispatch: { generation: number; inFlight?: Promise<void> } = { generation: 0 };
const optimisticSelectionGate = { generation: 0 };

/**
 * Bounded head start given to an uncached `agentChat.read` before unveiling an optimistic Session switch. Local Server
 * Core serves `agentChat.read` synchronously from memory or `agent_chat_snapshots` on the concurrent read lane (even
 * while `session.select` waits behind an ordered-lane write), avoiding a one-frame skeleton flash and a second React
 * mount, including right after a cold Server Core restart on a loaded runner. A remote SSH Host link caps the wait so
 * the Session still unveils promptly on slow links.
 */
const LOCAL_CHAT_HYDRATION_BUDGET_MS = 1000;
const REMOTE_CHAT_HYDRATION_BUDGET_MS = 250;

async function waitWithBudget(promise: Promise<void>, budgetMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            promise,
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, budgetMs);
            }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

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
 * Warms the Agent Chat projection cache on primary-button pointer down so an uncached `agentChat.read` gets a head
 * start before `click` commits the Session switch.
 */
export function warmSessionSelection(sessionId: string): void {
    const bootstrap = getBootstrap();
    if (!bootstrap || bootstrap.selectedSessionId === sessionId) return;
    prefetchSessionAgentChats(bootstrap, sessionId);
}

/**
 * Applies an optimistic Session switch immediately when the Session state is already in memory, then sends one
 * selection once it holds the dispatch slot (or settles as not selected when a newer click overtook it).
 */
async function didRequestSelection(sessionId: string): Promise<boolean> {
    const startedAtMs = performance.now();
    const optimisticGeneration = ++optimisticSelectionGate.generation;
    const initialBootstrap = useWorkbenchStore.getState().bootstrap;
    let wasPrefetched = false;
    if (canSelectSessionOptimistically(initialBootstrap, sessionId)) {
        const chatPrefetch = warmUncachedSessionAgentChats(initialBootstrap, sessionId);
        wasPrefetched = true;
        if (chatPrefetch !== undefined) {
            const budgetMs =
                environmentOfSession(sessionId) === undefined
                    ? LOCAL_CHAT_HYDRATION_BUDGET_MS
                    : REMOTE_CHAT_HYDRATION_BUDGET_MS;
            await waitWithBudget(chatPrefetch, budgetMs);
            if (optimisticGeneration !== optimisticSelectionGate.generation) return false;
        }
    }
    const currentBootstrap = useWorkbenchStore.getState().bootstrap;
    const optimistic = currentBootstrap
        ? beginOptimisticSessionSelection(currentBootstrap, sessionId)
        : undefined;
    const switchTiming = optimistic ? beginSessionSwitchTiming() : undefined;
    if (optimistic) {
        noteSessionSelection(sessionId);
        useWorkbenchStore.setState({ bootstrap: optimistic.bootstrap });
        if (!wasPrefetched) prefetchSessionAgentChats(getBootstrap(), sessionId);
        switchTiming?.replied();
        switchTiming?.converged();
        recordSessionSwitchLatency(performance.now() - startedAtMs);
    }
    const rollbackOptimistic = (): void => {
        if (!optimistic) return;
        switchTiming?.abandon();
        const latest = useWorkbenchStore.getState().bootstrap;
        const restored = latest
            ? rollbackOptimisticSessionSelection(latest, optimistic.attempt)
            : undefined;
        if (restored && restored !== latest) {
            if (restored.selectedSessionId !== undefined)
                noteSessionSelection(restored.selectedSessionId);
            useWorkbenchStore.setState({ bootstrap: restored });
        }
    };
    const releaseDispatch = await claimSelectionDispatch();
    // Superseded before it was sent: roll back if the replacement was non-optimistic and left our preview active.
    if (!releaseDispatch) {
        rollbackOptimistic();
        return false;
    }
    try {
        const selected = await didSendSelection(
            sessionId,
            releaseDispatch,
            optimistic !== undefined,
            wasPrefetched,
        );
        if (!selected) rollbackOptimistic();
        return selected;
    } catch (error) {
        rollbackOptimistic();
        throw error;
    } finally {
        // Normally already released when the reply arrived; this covers a throw before the request went out, which
        // would otherwise leave every later click waiting on the slot. Releasing twice is a no-op.
        releaseDispatch();
    }
}

/**
 * `session.select` publishes a `state.changed` event before returning its result. That event is the convergence path;
 * register before sending so delayed Preload event replay still settles history after the event-driven snapshot,
 * without queueing a second full `app.bootstrap` behind it.
 */
async function didSendSelection(
    sessionId: string,
    releaseDispatch: () => void,
    wasOptimisticallyApplied = false,
    wasPrefetched = false,
): Promise<boolean> {
    const convergence = registerSessionCommandConvergence('session.select');
    const startedAtMs = performance.now();
    const finishPerformanceRequest = beginRendererPerformanceRequest('session.select');
    const switchTiming = wasOptimisticallyApplied ? undefined : beginSessionSwitchTiming();
    if (!wasOptimisticallyApplied) {
        noteSessionSelection(sessionId);
        if (!wasPrefetched) prefetchSessionAgentChats(getBootstrap(), sessionId);
    }
    const selected = await tryCommand(translate('session.errors.selectFailed'), async () => {
        try {
            return await caxri.request('session.select', { sessionId });
        } finally {
            releaseDispatch();
            finishPerformanceRequest();
            switchTiming?.replied();
        }
    });
    if (selected === undefined) {
        switchTiming?.abandon();
        convergence.cancel();
        return false;
    }
    await convergence.promise;
    if (switchTiming) {
        switchTiming.converged();
        recordSessionSwitchLatency(performance.now() - startedAtMs);
    }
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
