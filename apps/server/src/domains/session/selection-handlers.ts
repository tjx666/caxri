import type { ServerEvent } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { errorLogFields, logEventCatalog } from '@caxri/system';

import type { AgentCoordinator } from '../agents';
import type { CaxriDatabase } from '../db';
import type { DomainHandlers } from '../domain-services';
import type { TerminalRestoreOptions, TerminalSuspensionService } from '../terminal';
import { SessionSelectionQueue } from './selection';

interface SessionSelectionHandlerOptions {
    agentChat: { resumeSession(sessionId: string): void };
    coordinator: Pick<AgentCoordinator, 'probeSessionPrimaryAgent'>;
    database: Pick<CaxriDatabase, 'getSession' | 'selectSession' | 'windowOpenSessions'> &
        Partial<Pick<CaxriDatabase, 'selectSessionWithSnapshot'>>;
    isSessionObservedVisible?: (sessionId: string) => boolean;
    logger?: StructuredLogger;
    mobileTerminalMutations: {
        runSessions<T>(sessionIds: readonly string[], task: () => Promise<T> | T): Promise<T>;
    };
    terminalSuspension: Pick<TerminalSuspensionService, 'observeVisibility'>;
    workbenchRoots: { validateSession(sessionId: string): Promise<boolean> };
    noteWindowViewing: (windowKey: string, sessionId: string) => void;
    restoreInterruptedTerminalsInBackground: (
        sessionId: string,
        options?: TerminalRestoreOptions,
    ) => void;
    send: (event: ServerEvent) => void;
    sendFullStateChange: (reason: 'session.resume') => void;
}

/**
 * Maps every window's current Open Sessions into the bounded wire map carried by `state.changed` (`kind: 'selection'`).
 */
export function snapshotWindowOpenSessions(
    database: Pick<CaxriDatabase, 'windowOpenSessions'>,
): Record<string, string[]> {
    const map: Record<string, string[]> = {};
    for (const [key, entry] of Object.entries(database.windowOpenSessions.all()))
        map[key] = entry.openSessionIds;
    return map;
}

/**
 * Durable Session selection and resume. Both run through one {@link SessionSelectionQueue} so the newest invocation
 * stays authoritative.
 */
export function createSessionSelectionHandlers(
    options: SessionSelectionHandlerOptions,
): Pick<DomainHandlers, 'session.resume' | 'session.select'> {
    const {
        agentChat,
        coordinator,
        database,
        isSessionObservedVisible,
        logger,
        mobileTerminalMutations,
        noteWindowViewing,
        restoreInterruptedTerminalsInBackground,
        send,
        sendFullStateChange,
        terminalSuspension,
        workbenchRoots,
    } = options;
    const sessionSelections = new SessionSelectionQueue();
    return {
        'session.select': ({ sessionId, windowKey }) =>
            sessionSelections.run(() => {
                const totalStartedAt = performance.now();
                const selectionSnapshot = database.selectSessionWithSnapshot?.(
                    sessionId,
                    windowKey,
                );
                const ownerWindowKey = selectionSnapshot
                    ? selectionSnapshot.ownerWindowKey
                    : database.selectSession(sessionId, windowKey).ownerWindowKey;
                const selected = selectionSnapshot
                    ? selectionSnapshot.selected
                    : database.getSession(sessionId)!;
                const databaseEndedAt = performance.now();
                const windowOpenSessions = selectionSnapshot
                    ? selectionSnapshot.windowOpenSessions
                    : snapshotWindowOpenSessions(database);
                const viewingKey = ownerWindowKey ?? windowKey;
                if (viewingKey) noteWindowViewing(viewingKey, sessionId);
                const isAlreadyObservedVisible = isSessionObservedVisible?.(sessionId) === true;
                if (!isAlreadyObservedVisible) terminalSuspension.observeVisibility();
                const windowEndedAt = performance.now();
                if (!isAlreadyObservedVisible) {
                    restoreInterruptedTerminalsInBackground(sessionId);
                    coordinator.probeSessionPrimaryAgent(sessionId);
                }
                // Validate worktree roots off the selection critical path: if the binding disappeared, validation
                // publishes its own `fallback` event (matching `root-services.ts`).
                void workbenchRoots.validateSession(sessionId).catch((error: unknown) =>
                    logger?.write('error', logEventCatalog.workbenchRoots.validateSessionFailed, {
                        fields: { sessionId, ...errorLogFields(error) },
                    }),
                );
                const resumeEndedAt = performance.now();
                send({
                    event: 'state.changed',
                    payload: {
                        kind: 'selection',
                        sessionId: selected.id,
                        projectId: selected.projectId,
                        ...(viewingKey && { windowKey: viewingKey }),
                        windowOpenSessions,
                        lastVisitedAt: selected.lastVisitedAt,
                    },
                });
                const broadcastEndedAt = performance.now();
                const totalMs = Math.round(broadcastEndedAt - totalStartedAt);
                if (totalMs >= 25)
                    logger?.write('info', logEventCatalog.session.selectionSlow, {
                        durationMs: totalMs,
                        fields: {
                            sessionId: selected.id,
                            projectId: selected.projectId,
                            totalMs,
                            dbMs: Math.round(databaseEndedAt - totalStartedAt),
                            windowMs: Math.round(windowEndedAt - databaseEndedAt),
                            resumeMs: Math.round(resumeEndedAt - windowEndedAt),
                            broadcastMs: Math.round(broadcastEndedAt - resumeEndedAt),
                        },
                    });
                return Promise.resolve({ ...selected, ownerWindowKey });
            }),
        // Under `session.detach`'s Session lock: a resume sent mid-detach relaunches everything it handed over.
        'session.resume': ({ sessionId, windowKey }) =>
            sessionSelections.run(() =>
                mobileTerminalMutations.runSessions([sessionId], async () => {
                    await workbenchRoots.validateSession(sessionId);
                    const { ownerWindowKey } = database.selectSession(sessionId, windowKey);
                    const viewingKey = ownerWindowKey ?? windowKey;
                    if (viewingKey) noteWindowViewing(viewingKey, sessionId);
                    terminalSuspension.observeVisibility();
                    // Detached Chats and PTY Agents both relaunch here, on the Agent Sessions they handed over.
                    agentChat.resumeSession(sessionId);
                    restoreInterruptedTerminalsInBackground(sessionId, { includeDetached: true });
                    coordinator.probeSessionPrimaryAgent(sessionId);
                    sendFullStateChange('session.resume');
                    return { ...database.getSession(sessionId)!, ownerWindowKey };
                }),
            ),
    };
}
