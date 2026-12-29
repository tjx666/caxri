import type { BootstrapState, ProjectRecord, SessionRecord } from '@caxri/protocol';
import { isEqual } from 'es-toolkit';

interface ConfirmedSelection {
    openSessionIds: string[] | undefined;
    projectLastVisitedAt: ReadonlyMap<string, number>;
    selectedProjectId: string | undefined;
    selectedSessionId: string | undefined;
    sessionLastVisitedAt: ReadonlyMap<string, number>;
}

interface PendingOptimisticSelection {
    attempt: number;
    optimisticLastVisitedAt: number;
    projectId: string;
    sessionId: string;
}

/**
 * Maximum clock skew between an optimistic `Date.now()` stamp and the Server's authoritative `lastVisitedAt` for which
 * the Renderer treats the Server echo as already represented on screen. Within this window, relative-time labels and
 * auto-collapse cutoffs are indistinguishable, while MRU ordering only cares that the selected Session and Project hold
 * the strictly largest timestamps.
 */
const MAX_SILENT_TIMESTAMP_DRIFT_MS = 60_000;

const optimisticSelection = {
    confirmed: undefined as ConfirmedSelection | undefined,
    nextAttempt: 0,
    pending: undefined as PendingOptimisticSelection | undefined,
};

function findActiveSession(
    bootstrap: BootstrapState,
    sessionId: string,
): SessionRecord | undefined {
    const target = bootstrap.sessions.find((session) => session.id === sessionId);
    return target && target.archivedAt === undefined ? target : undefined;
}

function isOwnedByAnotherWindow(bootstrap: BootstrapState, sessionId: string): boolean {
    return bootstrap.otherWindowOpenSessionIds?.includes(sessionId) === true;
}

function hasLoadedSessionState(bootstrap: BootstrapState, sessionId: string): boolean {
    return bootstrap.sessionStates.some((state) => state.sessionId === sessionId);
}

/**
 * True when the Renderer already holds everything needed to display `sessionId` in this window without waiting for
 * `session.select` to round-trip through Server Core.
 */
export function canSelectSessionOptimistically(
    bootstrap: BootstrapState | undefined,
    sessionId: string,
): boolean {
    if (!bootstrap || bootstrap.selectedSessionId === sessionId) return false;
    if (isOwnedByAnotherWindow(bootstrap, sessionId)) return false;
    if (findActiveSession(bootstrap, sessionId) === undefined) return false;
    return hasLoadedSessionState(bootstrap, sessionId);
}

function captureConfirmedSelection(bootstrap: BootstrapState): ConfirmedSelection {
    return {
        openSessionIds: bootstrap.openSessionIds,
        projectLastVisitedAt: new Map(
            bootstrap.projects.map((project) => [project.id, project.lastVisitedAt]),
        ),
        selectedProjectId: bootstrap.selectedProjectId,
        selectedSessionId: bootstrap.selectedSessionId,
        sessionLastVisitedAt: new Map(
            bootstrap.sessions.map((session) => [session.id, session.lastVisitedAt]),
        ),
    };
}

function nextMonotonicVisitedAt(
    bootstrap: BootstrapState,
    minimumTimestamp: number,
    excludeSessionId?: string,
    excludeProjectId?: string,
): number {
    let maxVisited = 0;
    for (const session of bootstrap.sessions) {
        if (session.id !== excludeSessionId && session.lastVisitedAt > maxVisited)
            maxVisited = session.lastVisitedAt;
    }
    for (const project of bootstrap.projects) {
        if (project.id !== excludeProjectId && project.lastVisitedAt > maxVisited)
            maxVisited = project.lastVisitedAt;
    }
    return Math.max(minimumTimestamp, maxVisited + 1);
}

function stampRecordVisitedAt<TRecord extends { id: string; lastVisitedAt: number }>(
    records: TRecord[],
    targetId: string,
    lastVisitedAt: number,
): TRecord[] {
    const index = records.findIndex((record) => record.id === targetId);
    if (index === -1 || records[index].lastVisitedAt === lastVisitedAt) return records;
    const next = [...records];
    next[index] = { ...records[index], lastVisitedAt };
    return next;
}

function stampSessionVisitedAt(
    sessions: SessionRecord[],
    sessionId: string,
    lastVisitedAt: number,
): SessionRecord[] {
    return stampRecordVisitedAt(sessions, sessionId, lastVisitedAt);
}

function stampProjectVisitedAt(
    projects: ProjectRecord[],
    projectId: string,
    lastVisitedAt: number,
): ProjectRecord[] {
    return stampRecordVisitedAt(projects, projectId, lastVisitedAt);
}

function applyOptimisticOverlay(
    bootstrap: BootstrapState,
    pending: PendingOptimisticSelection,
): BootstrapState {
    const target = findActiveSession(bootstrap, pending.sessionId);
    if (
        !target ||
        isOwnedByAnotherWindow(bootstrap, pending.sessionId) ||
        !hasLoadedSessionState(bootstrap, pending.sessionId)
    ) {
        optimisticSelection.pending = undefined;
        optimisticSelection.confirmed = undefined;
        return bootstrap;
    }
    const lastVisitedAt = nextMonotonicVisitedAt(
        bootstrap,
        pending.optimisticLastVisitedAt,
        target.id,
        target.projectId,
    );
    pending.optimisticLastVisitedAt = lastVisitedAt;
    pending.projectId = target.projectId;
    const shouldUpdateOpenSessions =
        bootstrap.windowKey !== undefined || bootstrap.openSessionIds !== undefined;
    const nextOpenSessionIds = shouldUpdateOpenSessions
        ? isEqual(bootstrap.openSessionIds, [target.id])
            ? bootstrap.openSessionIds
            : [target.id]
        : bootstrap.openSessionIds;
    const sessions = stampSessionVisitedAt(bootstrap.sessions, target.id, lastVisitedAt);
    const projects = stampProjectVisitedAt(bootstrap.projects, target.projectId, lastVisitedAt);
    if (
        bootstrap.selectedSessionId === target.id &&
        bootstrap.selectedProjectId === target.projectId &&
        nextOpenSessionIds === bootstrap.openSessionIds &&
        sessions === bootstrap.sessions &&
        projects === bootstrap.projects
    )
        return bootstrap;
    return {
        ...bootstrap,
        sessions,
        projects,
        selectedSessionId: target.id,
        selectedProjectId: target.projectId,
        ...(shouldUpdateOpenSessions && { openSessionIds: nextOpenSessionIds }),
    };
}

/**
 * Starts an optimistic Session selection when `sessionId` can be rendered immediately in this window.
 */
export function beginOptimisticSessionSelection(
    bootstrap: BootstrapState,
    sessionId: string,
    now = Date.now(),
): { attempt: number; bootstrap: BootstrapState } | undefined {
    if (optimisticSelection.pending?.sessionId === sessionId) {
        return {
            attempt: optimisticSelection.pending.attempt,
            bootstrap,
        };
    }
    const target = findActiveSession(bootstrap, sessionId);
    if (!target || isOwnedByAnotherWindow(bootstrap, sessionId)) return undefined;
    if (bootstrap.selectedSessionId === sessionId) return undefined;
    if (!hasLoadedSessionState(bootstrap, sessionId)) return undefined;
    optimisticSelection.confirmed ??= captureConfirmedSelection(bootstrap);
    const attempt = ++optimisticSelection.nextAttempt;
    const optimisticLastVisitedAt = nextMonotonicVisitedAt(
        bootstrap,
        now,
        target.id,
        target.projectId,
    );
    const pending: PendingOptimisticSelection = {
        attempt,
        optimisticLastVisitedAt,
        projectId: target.projectId,
        sessionId: target.id,
    };
    optimisticSelection.pending = pending;
    return {
        attempt,
        bootstrap: applyOptimisticOverlay(bootstrap, pending),
    };
}

function isStrictlyNewestRecord<TRecord extends { id: string; lastVisitedAt: number }>(
    records: readonly TRecord[],
    targetId: string,
    serverRecords: readonly TRecord[],
): boolean {
    const currentTarget = records.find((record) => record.id === targetId);
    const serverTarget = serverRecords.find((record) => record.id === targetId);
    if (!currentTarget || !serverTarget) return false;
    if (
        Math.abs(currentTarget.lastVisitedAt - serverTarget.lastVisitedAt) >
        MAX_SILENT_TIMESTAMP_DRIFT_MS
    )
        return false;
    return records.every(
        (record) => record.id === targetId || record.lastVisitedAt < currentTarget.lastVisitedAt,
    );
}

function isSelectionEquivalentOnScreen(
    current: BootstrapState,
    appliedFromServer: BootstrapState,
    sessionId: string,
    projectId: string,
): boolean {
    if (current.selectedSessionId !== appliedFromServer.selectedSessionId) return false;
    if (current.selectedProjectId !== appliedFromServer.selectedProjectId) return false;
    if (!isEqual(current.openSessionIds, appliedFromServer.openSessionIds)) return false;
    if (!isEqual(current.otherWindowOpenSessionIds, appliedFromServer.otherWindowOpenSessionIds))
        return false;
    return (
        isStrictlyNewestRecord(current.sessions, sessionId, appliedFromServer.sessions) &&
        isStrictlyNewestRecord(current.projects, projectId, appliedFromServer.projects)
    );
}

function restoreConfirmedSelection(
    current: BootstrapState,
    confirmed: ConfirmedSelection,
    pending: PendingOptimisticSelection,
): BootstrapState {
    const previousSessionVisitedAt = confirmed.sessionLastVisitedAt.get(pending.sessionId);
    const sessions =
        previousSessionVisitedAt === undefined
            ? current.sessions
            : stampSessionVisitedAt(current.sessions, pending.sessionId, previousSessionVisitedAt);
    const previousProjectVisitedAt = confirmed.projectLastVisitedAt.get(pending.projectId);
    const projects =
        previousProjectVisitedAt === undefined
            ? current.projects
            : stampProjectVisitedAt(current.projects, pending.projectId, previousProjectVisitedAt);
    const shouldRestoreOpenSessions =
        current.windowKey !== undefined ||
        current.openSessionIds !== undefined ||
        confirmed.openSessionIds !== undefined;
    return {
        ...current,
        ...(sessions !== current.sessions && { sessions }),
        ...(projects !== current.projects && { projects }),
        selectedSessionId: confirmed.selectedSessionId,
        selectedProjectId: confirmed.selectedProjectId,
        ...(shouldRestoreOpenSessions && { openSessionIds: confirmed.openSessionIds }),
    };
}

function stripPendingOptimisticSelection(current: BootstrapState): BootstrapState {
    const { confirmed, pending } = optimisticSelection;
    if (!pending || !confirmed) return current;
    return restoreConfirmedSelection(current, confirmed, pending);
}

/**
 * Reconciles an incoming `state.changed` (`kind: 'selection'`) snapshot with any active optimistic selection:
 *
 * - Evaluates `applyServerSelection` against the stripped Server-confirmed baseline so another window's selection event
 *   cannot inherit the unconfirmed optimistic `selectedSessionId` or pollute `confirmed` timestamps.
 * - When the Server echo matches the active optimistic selection and every visible selection field plus MRU ordering
 *   already matches `current`, returns `current` unchanged so Zustand emits zero extra React renders.
 * - When a newer optimistic selection is still in flight while an older selection's echo arrives, updates the fallback
 *   baseline to the Server state and keeps the newer optimistic selection overlaid so the UI never snaps back.
 */
export function reconcileOptimisticSelectionSnapshot(
    current: BootstrapState,
    applyServerSelection: (confirmedBase: BootstrapState) => BootstrapState,
    payloadSessionId: string,
): BootstrapState {
    const { pending } = optimisticSelection;
    if (!pending) return applyServerSelection(current);
    const appliedFromServer = applyServerSelection(stripPendingOptimisticSelection(current));
    if (
        pending.sessionId === payloadSessionId &&
        appliedFromServer.selectedSessionId === pending.sessionId
    ) {
        const { projectId, sessionId } = pending;
        optimisticSelection.pending = undefined;
        optimisticSelection.confirmed = undefined;
        return isSelectionEquivalentOnScreen(current, appliedFromServer, sessionId, projectId)
            ? current
            : appliedFromServer;
    }
    optimisticSelection.confirmed = captureConfirmedSelection(appliedFromServer);
    return applyOptimisticOverlay(appliedFromServer, pending);
}

/**
 * Keeps an in-flight optimistic selection overlaid across a full `app.bootstrap` read that started before the Server
 * processed `session.select`, or clears the overlay once the full snapshot itself reflects the selection.
 */
export function withPendingOptimisticSelection(serverSnapshot: BootstrapState): BootstrapState {
    const { pending } = optimisticSelection;
    if (!pending) return serverSnapshot;
    if (serverSnapshot.selectedSessionId === pending.sessionId) {
        optimisticSelection.pending = undefined;
        optimisticSelection.confirmed = undefined;
        return serverSnapshot;
    }
    optimisticSelection.confirmed = captureConfirmedSelection(serverSnapshot);
    return applyOptimisticOverlay(serverSnapshot, pending);
}

/**
 * Keeps an in-flight optimistic selection's monotonic `lastVisitedAt` stamps from regressing when an incremental
 * `app.records` refresh lands before `session.select` commits on the Server.
 */
export function preservePendingOptimisticTimestamps(snapshot: BootstrapState): BootstrapState {
    const { pending } = optimisticSelection;
    if (!pending) return snapshot;
    const lastVisitedAt = nextMonotonicVisitedAt(
        snapshot,
        pending.optimisticLastVisitedAt,
        pending.sessionId,
        pending.projectId,
    );
    pending.optimisticLastVisitedAt = lastVisitedAt;
    const sessions = stampSessionVisitedAt(snapshot.sessions, pending.sessionId, lastVisitedAt);
    const projects = stampProjectVisitedAt(snapshot.projects, pending.projectId, lastVisitedAt);
    return sessions === snapshot.sessions && projects === snapshot.projects
        ? snapshot
        : { ...snapshot, sessions, projects };
}

/**
 * Rolls back the latest optimistic selection when `session.select` fails or redirects to another window that owns the
 * Session. Superseded attempts are ignored so an older failure never clobbers a newer click.
 */
export function rollbackOptimisticSessionSelection(
    current: BootstrapState,
    attempt: number,
): BootstrapState {
    const { confirmed, pending } = optimisticSelection;
    if (!pending || pending.attempt !== attempt) return current;
    optimisticSelection.pending = undefined;
    optimisticSelection.confirmed = undefined;
    if (!confirmed) return current;
    return restoreConfirmedSelection(current, confirmed, pending);
}

/**
 * Drops any in-flight optimistic `session.select` overlay when a newer local Session creation immediately claims
 * selection in this window, so an older selection's rollback or echo cannot restore a superseded baseline.
 */
export function clearPendingOptimisticSelection(): void {
    optimisticSelection.confirmed = undefined;
    optimisticSelection.pending = undefined;
}

export function resetOptimisticSessionSelectionForTests(): void {
    optimisticSelection.confirmed = undefined;
    optimisticSelection.nextAttempt = 0;
    optimisticSelection.pending = undefined;
}
