import type { MethodResult, ProjectRecord, SessionPullRequest } from '@caxri/protocol';
import { SESSION_MARK_DONE_BATCH_MAX } from '@caxri/protocol';

import { translate } from '../../i18n';
import { caxri } from '../../lib/caxri';
import { sessionsByEnvironment } from '../../lib/environment-routing';
import { openExternalUrl } from '../../lib/external-link';
import { caxriQueryKey, queryClient } from '../../queries/client';
import { getBootstrap, getSelectedSession, selectSelectedProject } from '../../stores/selectors';
import { registerSessionCommandConvergence } from '../../stores/session-command-convergence';
import { pushToast, tryCommand } from '../../stores/toasts';
import { refreshWorkbench, showSessionTitle } from '../../stores/workbench';
import {
    beginPendingSessionTitle,
    settlePendingSessionTitle,
} from '../../stores/workbench-session-titles';
import { requestPinnedSessionReveal } from './pinned-session-reveal';

export {
    activateSessionRow,
    canNavigateSessionHistory,
    commitMruSession,
    didSelectSession,
    navigateSessionHistory,
    openSession,
    selectAdjacentSession,
    selectProject,
    switchMruSession,
    warmSessionSelection,
} from './selection/selection-commands';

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
