import type { BootstrapState, SessionRecord, SessionState, TerminalRecord } from '@caxri/protocol';

import { mergeExternalEditorTabs } from '../features/editor/external-editor-state';
import { caxri } from '../lib/caxri';
import { environmentOfSession, environmentOfTerminal } from '../lib/environment-routing';
import {
    pendingOptimisticSessionCreation,
    pendingOptimisticTerminalCreation,
    preserveSingleTerminalPaneLayout,
} from './workbench/optimistic-session-registry';
import { markEnvironmentChanged } from './workbench-environments';
import { applyPendingSessionStatePatches, sessionStateWrites } from './workbench-session-patches';
import { withPendingSessionTitles } from './workbench-session-titles';

interface ReadOrderTracker {
    active: Map<number, ReadonlySet<string>>;
    appliedById: Map<string, number>;
    sent: number;
}

function createReadOrderTracker(): ReadOrderTracker {
    return { active: new Map(), appliedById: new Map(), sent: 0 };
}

function beginTrackedRead(tracker: ReadOrderTracker, ids: ReadonlySet<string> = new Set()): number {
    tracker.sent += 1;
    tracker.active.set(tracker.sent, new Set(ids));
    return tracker.sent;
}

function finishTrackedRead(tracker: ReadOrderTracker, readSequence: number): void {
    tracker.active.delete(readSequence);
    const oldestActiveSequence = Math.min(...tracker.active.keys());
    for (const [id, appliedSequence] of tracker.appliedById)
        if (oldestActiveSequence >= appliedSequence) tracker.appliedById.delete(id);
}

function acceptTrackedReads(
    tracker: ReadOrderTracker,
    ids: Iterable<string>,
    readSequence: number,
): Set<string> {
    const accepted = new Set<string>();
    for (const id of ids) {
        if ((tracker.appliedById.get(id) ?? -1) > readSequence) continue;
        accepted.add(id);
        tracker.appliedById.set(id, readSequence);
    }
    return accepted;
}

/**
 * Per-Terminal and per-Session-state request ordering for the two read paths that can overlap: full `app.bootstrap` and
 * targeted `app.records`. One monotonic counter per slice timestamps request issuance, while `appliedById` keeps the
 * latest successfully applied read for each affected ID. Entries retire as soon as no older request can still resolve,
 * so deleted IDs cannot accumulate as permanent tombstones.
 */
const terminalReads = createReadOrderTracker();
const sessionStateReads = createReadOrderTracker();

export function beginTerminalRead(terminalIds: ReadonlySet<string> = new Set()): number {
    return beginTrackedRead(terminalReads, terminalIds);
}

export function finishTerminalRead(readSequence: number): void {
    finishTrackedRead(terminalReads, readSequence);
}

/**
 * Narrows a read's Terminal IDs to the ones it is still the newest read for, and records it as their latest applied
 * read. Callers apply exactly the returned IDs, so an older response can never roll `dead` back to `running` or
 * resurrect a Terminal a newer targeted read already deleted.
 */
function acceptTerminalReads(terminalIds: Iterable<string>, readSequence: number): Set<string> {
    return acceptTrackedReads(terminalReads, terminalIds, readSequence);
}

export function beginSessionStateRead(sessionIds: ReadonlySet<string> = new Set()): number {
    return beginTrackedRead(sessionStateReads, sessionIds);
}

export function finishSessionStateRead(readSequence: number): void {
    finishTrackedRead(sessionStateReads, readSequence);
}

/**
 * Narrows a read's Session IDs to the ones it is still the newest `SessionState` read for.
 */
function acceptSessionStateReads(sessionIds: Iterable<string>, readSequence: number): Set<string> {
    return acceptTrackedReads(sessionStateReads, sessionIds, readSequence);
}

/**
 * Adds each requested Terminal's owning Session to a targeted read. Deleting a Session removes its Terminals in the
 * same database step, while teardown emits per-Terminal events before the full refresh lands; reading only the Terminal
 * dropped it and left its Session row behind, so the sidebar row flashed the shell icon before disappearing.
 */
function withOwningSessionIds(
    sessionIds: ReadonlySet<string>,
    terminalIds: ReadonlySet<string>,
    terminals: readonly TerminalRecord[],
): Set<string> {
    const owning = new Set(sessionIds);
    for (const terminal of terminals)
        if (terminalIds.has(terminal.id)) owning.add(terminal.sessionId);
    return owning;
}

function replaceRequestedByKey<Record>(
    current: readonly Record[],
    requestedKeys: ReadonlySet<string>,
    updates: readonly Record[],
    keyOf: (record: Record) => string,
): Record[] {
    const updatesByKey = new Map(updates.map((record) => [keyOf(record), record]));
    const currentKeys = new Set(current.map(keyOf));
    return [
        ...current.flatMap((record) => {
            const key = keyOf(record);
            if (!requestedKeys.has(key)) return [record];
            const update = updatesByKey.get(key);
            return update ? [update] : [];
        }),
        ...updates.filter((record) => !currentKeys.has(keyOf(record))),
    ];
}

/**
 * Replaces the Sessions and accepted Terminals a targeted `app.records` read covered; a requested ID the read no longer
 * returns was deleted.
 */
function replaceRecordRead(
    current: { sessions: readonly SessionRecord[]; terminals: readonly TerminalRecord[] },
    sessionIds: ReadonlySet<string>,
    acceptedTerminalIds: ReadonlySet<string>,
    records: { sessions: readonly SessionRecord[]; terminals: readonly TerminalRecord[] },
): { sessions: SessionRecord[]; terminals: TerminalRecord[] } {
    return {
        sessions: replaceRequestedByKey(
            current.sessions,
            sessionIds,
            records.sessions,
            (r) => r.id,
        ),
        terminals: replaceRequestedByKey(
            current.terminals,
            acceptedTerminalIds,
            records.terminals.filter((terminal) => acceptedTerminalIds.has(terminal.id)),
            (r) => r.id,
        ),
    };
}

function replaceRequestedSessionStates(
    current: readonly SessionState[],
    requestedSessionIds: ReadonlySet<string>,
    updates: readonly SessionState[],
): SessionState[] {
    const existingBySessionId = new Map(current.map((state) => [state.sessionId, state]));
    const preservedUpdates = updates.map((state) =>
        preserveSingleTerminalPaneLayout(existingBySessionId.get(state.sessionId), state),
    );
    return replaceRequestedByKey(
        current,
        requestedSessionIds,
        preservedUpdates,
        (s) => s.sessionId,
    );
}

function applyFullTrackedSnapshot<Record>(
    tracker: ReadOrderTracker,
    current: readonly Record[],
    incoming: readonly Record[],
    readSequence: number,
    keyOf: (record: Record) => string,
): Record[] {
    const currentKeys = new Set(current.map(keyOf));
    const candidateKeys = new Set([
        ...currentKeys,
        ...incoming.map(keyOf),
        ...tracker.appliedById.keys(),
    ]);
    for (const ids of tracker.active.values()) for (const id of ids) candidateKeys.add(id);
    const authoritativeKeys = acceptTrackedReads(tracker, candidateKeys, readSequence);
    const safeIncoming = incoming.filter((record) => {
        const key = keyOf(record);
        return authoritativeKeys.has(key) || currentKeys.has(key);
    });
    return replaceRequestedByKey(current, authoritativeKeys, safeIncoming, keyOf);
}

/**
 * Applies every Terminal in a full snapshot except IDs already covered by a newer successful targeted read. The current
 * record (or its absence) is preserved for those IDs, so an older bootstrap cannot roll `dead` back to `running` or
 * resurrect a targeted deletion.
 */
export function applyFullTerminalSnapshot(
    current: readonly TerminalRecord[],
    incoming: readonly TerminalRecord[],
    readSequence: number,
): TerminalRecord[] {
    return applyFullTrackedSnapshot(terminalReads, current, incoming, readSequence, (r) => r.id);
}

/**
 * Applies every `SessionState` in a full snapshot except Sessions already covered by a newer successful targeted read.
 */
export function applyFullSessionStateSnapshot(
    current: readonly SessionState[],
    incoming: readonly SessionState[],
    readSequence: number,
): SessionState[] {
    return applyFullTrackedSnapshot(
        sessionStateReads,
        current,
        incoming,
        readSequence,
        (state) => state.sessionId,
    );
}

/**
 * Coalesces targeted `app.records` reads across `state.changed` events and explicit command waits (such as `Cmd+T`
 * creating a Terminal), keeping ordering safe against overlapping `app.bootstrap` snapshots.
 */
export function createWorkbenchRecordRefresh(dependencies: {
    getBootstrap: () => BootstrapState | undefined;
    mergeBootstrap: (updater: (current: BootstrapState) => BootstrapState) => void;
    refreshWorkbench: () => Promise<void>;
    supportsRecordReads: () => boolean;
}) {
    const recordRefresh = {
        inFlight: undefined as Promise<void> | undefined,
        queued: undefined as Promise<void> | undefined,
        sessionIds: new Set<string>(),
        terminalIds: new Set<string>(),
    };
    const pendingSessionRecordIds = new Set<string>();
    const pendingTerminalRecordIds = new Set<string>();

    function applyRecordSnapshot(
        sessionIds: ReadonlySet<string>,
        terminalIds: ReadonlySet<string>,
        records: {
            sessions: SessionRecord[];
            terminals: TerminalRecord[];
            sessionStates?: SessionState[];
        },
        sessionReadStamp: number,
        terminalReadSequence: number | undefined,
        sessionStateReadSequence: number | undefined,
    ): void {
        dependencies.mergeBootstrap((current) => {
            const acceptedTerminalIds =
                terminalReadSequence === undefined
                    ? new Set<string>()
                    : acceptTerminalReads(terminalIds, terminalReadSequence);
            const acceptedSessionStateIds =
                sessionStateReadSequence === undefined || records.sessionStates === undefined
                    ? new Set<string>()
                    : acceptSessionStateReads(sessionIds, sessionStateReadSequence);
            return {
                ...current,
                ...replaceRecordRead(current, sessionIds, acceptedTerminalIds, {
                    sessions: withPendingSessionTitles(records.sessions),
                    terminals: records.terminals,
                }),
                ...(acceptedSessionStateIds.size > 0 &&
                    records.sessionStates !== undefined && {
                        sessionStates: replaceRequestedSessionStates(
                            current.sessionStates,
                            acceptedSessionStateIds,
                            applyPendingSessionStatePatches(
                                records.sessionStates.filter((state) =>
                                    acceptedSessionStateIds.has(state.sessionId),
                                ),
                                sessionReadStamp,
                                acceptedSessionStateIds,
                            ).map(mergeExternalEditorTabs),
                        ),
                    }),
            };
        });
    }

    async function runRecordRefresh(
        sessionIds: ReadonlySet<string>,
        terminalIds: ReadonlySet<string>,
    ): Promise<void> {
        const sessionReadStamp = sessionStateWrites.sent;
        const terminalReadSequence =
            terminalIds.size > 0 ? beginTerminalRead(terminalIds) : undefined;
        const sessionStateReadSequence =
            sessionIds.size > 0 ? beginSessionStateRead(sessionIds) : undefined;
        try {
            const records = await caxri.request('app.records', {
                sessionIds: [...sessionIds],
                terminalIds: [...terminalIds],
                ...(sessionIds.size > 0 && { includeSessionStates: true }),
            });
            applyRecordSnapshot(
                sessionIds,
                terminalIds,
                records,
                sessionReadStamp,
                terminalReadSequence,
                sessionStateReadSequence,
            );
        } catch {
            await dependencies.refreshWorkbench();
        } finally {
            if (terminalReadSequence !== undefined) finishTerminalRead(terminalReadSequence);
            if (sessionStateReadSequence !== undefined)
                finishSessionStateRead(sessionStateReadSequence);
            recordRefresh.inFlight = undefined;
            recordRefresh.sessionIds = new Set();
            recordRefresh.terminalIds = new Set();
            if (
                !recordRefresh.queued &&
                (pendingSessionRecordIds.size > 0 || pendingTerminalRecordIds.size > 0)
            )
                // Genuinely fire-and-forget: this kicks off the next coalesced refresh round, and
                // scheduleRecordRefresh() already catches its own failures internally.
                void scheduleRecordRefresh();
        }
    }

    async function runQueuedRecordRefresh(waitFor: Promise<void>): Promise<void> {
        await waitFor;
        recordRefresh.queued = undefined;
        if (pendingSessionRecordIds.size === 0 && pendingTerminalRecordIds.size === 0)
            return recordRefresh.inFlight;
        return scheduleRecordRefresh();
    }

    function scheduleRecordRefresh(): Promise<void> {
        if (recordRefresh.inFlight) {
            if (pendingSessionRecordIds.size === 0 && pendingTerminalRecordIds.size === 0)
                return recordRefresh.inFlight;
            recordRefresh.queued ??= runQueuedRecordRefresh(recordRefresh.inFlight);
            return recordRefresh.queued;
        }
        const bootstrap = dependencies.getBootstrap();
        if (!bootstrap || !dependencies.supportsRecordReads()) {
            pendingSessionRecordIds.clear();
            pendingTerminalRecordIds.clear();
            return dependencies.refreshWorkbench();
        }
        const terminalIds = new Set(pendingTerminalRecordIds);
        const sessionIds = withOwningSessionIds(
            pendingSessionRecordIds,
            terminalIds,
            bootstrap.terminals,
        );
        pendingSessionRecordIds.clear();
        pendingTerminalRecordIds.clear();
        recordRefresh.sessionIds = sessionIds;
        recordRefresh.terminalIds = terminalIds;
        recordRefresh.inFlight = runRecordRefresh(sessionIds, terminalIds);
        return recordRefresh.inFlight;
    }

    return {
        applyRecordsChange(
            this: void,
            sessionIds: readonly string[],
            terminalIds: readonly string[],
            options: { joinInFlightUnknownSessions?: boolean } = {},
        ) {
            if (
                options.joinInFlightUnknownSessions &&
                recordRefresh.inFlight !== undefined &&
                terminalIds.length === 0 &&
                sessionIds.length > 0
            ) {
                const bootstrap = dependencies.getBootstrap();
                const knownSessionIds = new Set(bootstrap?.sessions.map((session) => session.id));
                const canJoinInFlight = sessionIds.every(
                    (id) =>
                        !knownSessionIds.has(id) &&
                        recordRefresh.sessionIds.has(id) &&
                        !pendingSessionRecordIds.has(id),
                );
                if (canJoinInFlight) return recordRefresh.inFlight;
            }
            /**
             * An in-flight optimistic `session.create` receives its authoritative Session, Terminal, and `SessionState`
             * inline in the RPC reply right after the Server's `state.changed` (`kind: 'records'`) broadcast, so skip
             * issuing a duplicate `app.records` read for those IDs while creation is settling.
             */
            for (const sessionId of sessionIds)
                if (pendingOptimisticSessionCreation(sessionId) === undefined)
                    pendingSessionRecordIds.add(sessionId);
            for (const terminalId of terminalIds)
                if (pendingOptimisticTerminalCreation(terminalId) === undefined)
                    pendingTerminalRecordIds.add(terminalId);
            if (
                pendingSessionRecordIds.size === 0 &&
                pendingTerminalRecordIds.size === 0 &&
                !recordRefresh.inFlight
            )
                return Promise.resolve();
            return scheduleRecordRefresh();
        },
        refreshRecords(this: void, sessionIds: readonly string[], terminalIds: readonly string[]) {
            const bootstrap = dependencies.getBootstrap();
            if (!bootstrap || !dependencies.supportsRecordReads())
                return dependencies.refreshWorkbench();
            const sshHostEnvironmentIds = new Set<string>();
            for (const sessionId of sessionIds) {
                const environmentId = environmentOfSession(sessionId);
                if (environmentId) sshHostEnvironmentIds.add(environmentId);
            }
            for (const terminalId of terminalIds) {
                const environmentId = environmentOfTerminal(terminalId);
                if (environmentId) sshHostEnvironmentIds.add(environmentId);
            }
            if (sshHostEnvironmentIds.size > 0) {
                for (const environmentId of sshHostEnvironmentIds)
                    markEnvironmentChanged(environmentId);
                return dependencies.refreshWorkbench();
            }
            const requestedTerminals = new Set(terminalIds);
            const requestedSessions = withOwningSessionIds(
                new Set(sessionIds),
                requestedTerminals,
                bootstrap.terminals,
            );
            const knownTerminalIds = new Set(bootstrap.terminals.map((terminal) => terminal.id));
            // A newly created Terminal UUID absent from the store can only enter an in-flight targeted read after the
            // mutation committed on the Server, so joining that read guarantees freshness with one round trip.
            const canJoinInFlight =
                recordRefresh.inFlight !== undefined &&
                requestedTerminals.size > 0 &&
                [...requestedTerminals].every(
                    (id) =>
                        !knownTerminalIds.has(id) &&
                        recordRefresh.terminalIds.has(id) &&
                        !pendingTerminalRecordIds.has(id),
                ) &&
                [...requestedSessions].every(
                    (id) => recordRefresh.sessionIds.has(id) && !pendingSessionRecordIds.has(id),
                );
            if (canJoinInFlight) return recordRefresh.inFlight!;
            for (const sessionId of requestedSessions) pendingSessionRecordIds.add(sessionId);
            for (const terminalId of requestedTerminals) pendingTerminalRecordIds.add(terminalId);
            return scheduleRecordRefresh();
        },
    };
}
