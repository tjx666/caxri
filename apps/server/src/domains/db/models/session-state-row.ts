import type { SessionState } from '@caxri/protocol';
import { sessionStateSchema } from '@caxri/protocol';
import { rememberBounded } from '@caxri/utils';
import { eq } from 'drizzle-orm';

import type { CaxriDrizzleDatabase } from '../connection';
import { CURRENT_SESSION_STATE_VERSION, sessions, sessionViews } from '../schema';
import { defaultSessionPaneLayout } from './session-terminal-layout';
import type { WorkbenchEditorStates } from './workbench-editor-state';
import { workbenchEditorStatesSchema } from './workbench-editor-state';

/**
 * The stored `session_views` row joined with its Session's Project binding, as every read in
 * {@link ../models/sessions.SessionsModel} selects it.
 */
export interface SessionStateRow {
    sessionId: string;
    projectId: string;
    workbenchRootProjectId: string | null;
    revision: number;
    stateVersion: number;
    rootsJson: string;
    desiredSecondarySidebarViewContainerId: string;
}

export interface SessionStateRepair {
    reason: 'invalid_json' | 'invalid_shape' | 'unsupported_version';
    sessionId: string;
    stateVersion: number;
}

/**
 * One `session.updateState` that stored exactly the row it found, reported with this lifetime's running totals.
 *
 * A write nobody can see is the hardest kind of defect to find: it costs a round trip and a SQLite write per
 * occurrence, and it turns an ordinary interaction into a failure surface, because the Session behind it may have been
 * deleted or the application may be quitting by the time the write lands. That is exactly how "Unable to activate
 * Terminal" reached unrelated E2E specs (#877): a Terminal regaining focus rebuilt an identical pane layout and wrote
 * it back, and nothing anywhere recorded that the write changed nothing. Each report carries both the occurrence and
 * the totals so the real volume stays readable without one client having to sample it.
 */
export interface SessionStateUnchangedWrite {
    sessionId: string;
    workbenchRootProjectId: string;
    unchangedWrites: number;
    totalWrites: number;
}

/**
 * Upper bound on remembered parses: more than the Sessions a heavy profile keeps, small enough that the cache stays a
 * few megabytes.
 */
const PARSE_CACHE_MAX_SESSIONS = 8192;

interface ParsedStateEntry {
    /**
     * Everything the parse reads from the row, so an equal key always yields an equal state.
     */
    key: string;
    rootsJson: string;
    state: SessionState;
}

/**
 * The last healthy parse of each Session's stored state. Every `app.bootstrap` re-reads every active Session's row, and
 * validating a few thousand unchanged `rootsJson` documents with Zod was a third of the Server's time for a bootstrap
 * (about 25 of 80 ms for 2,000 active Sessions), re-run on each Session switch. A row rewrites its `revision` on every
 * change, so an unchanged row is recognised by key plus the exact `rootsJson` text and answered without parsing.
 */
const parsedStates = new Map<string, ParsedStateEntry>();

/**
 * Per-lifetime counters so a regression in the hit rate is visible in diagnostics instead of only in latency.
 */
export const sessionStateParseStats = { hits: 0, misses: 0 };

/**
 * `fallbackPaneLayout` covers a Workbench Root the Session has never arranged: the row itself is healthy, so this is an
 * ordinary first visit rather than a repair.
 *
 * The returned state is the caller's own copy, so mutating it never reaches the parse cache. A caller that only
 * serializes the result passes `isShared` to receive the cache's deeply frozen instance instead: copying two thousand
 * states cost as much as parsing them.
 */
export function parseSessionState(
    row: SessionStateRow,
    fallbackPaneLayout: () => SessionState['paneLayout'],
    isShared = false,
): { state: SessionState; isNewRoot: boolean } | { reason: SessionStateRepair['reason'] } {
    if (row.stateVersion !== CURRENT_SESSION_STATE_VERSION)
        return { reason: 'unsupported_version' };
    const key = [
        row.revision,
        row.workbenchRootProjectId ?? row.projectId,
        row.desiredSecondarySidebarViewContainerId,
    ].join('\u{0}');
    const cached = parsedStates.get(row.sessionId);
    if (cached?.key === key && cached.rootsJson === row.rootsJson) {
        sessionStateParseStats.hits += 1;
        return { state: isShared ? cached.state : structuredClone(cached.state), isNewRoot: false };
    }
    sessionStateParseStats.misses += 1;
    const parsed = parseUncachedSessionState(row, fallbackPaneLayout);
    // A first visit takes its pane layout from `fallbackPaneLayout`, which mints fresh ids, so only a row that already
    // holds the root's state is a pure function of the key.
    if ('state' in parsed && !parsed.isNewRoot) {
        const state = deepFreeze(structuredClone(parsed.state));
        rememberBounded(
            parsedStates,
            row.sessionId,
            { key, rootsJson: row.rootsJson, state },
            PARSE_CACHE_MAX_SESSIONS,
        );
        if (isShared) return { state, isNewRoot: false };
    }
    return parsed;
}

function deepFreeze<T>(value: T): T {
    if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}

function parseUncachedSessionState(
    row: SessionStateRow,
    fallbackPaneLayout: () => SessionState['paneLayout'],
): { state: SessionState; isNewRoot: boolean } | { reason: SessionStateRepair['reason'] } {
    let workbenchStatesSource: unknown;
    try {
        workbenchStatesSource = JSON.parse(row.rootsJson) as unknown;
    } catch {
        return { reason: 'invalid_json' };
    }
    const workbenchStates = workbenchEditorStatesSchema.safeParse(workbenchStatesSource);
    if (!workbenchStates.success) return { reason: 'invalid_shape' };
    const workbenchRootProjectId = row.workbenchRootProjectId ?? row.projectId;
    // `z.record`'s inferred value type promises every key is present; cast through the `Partial`
    // alias so the lookup below is correctly typed as possibly missing.
    const states: WorkbenchEditorStates = workbenchStates.data;
    const rootState = states[workbenchRootProjectId];
    const candidate: unknown = {
        sessionId: row.sessionId,
        revision: row.revision,
        workbenchRootProjectId,
        editorRemapOperationId: rootState?.editorRemapOperationId,
        // Availability is presentation state. Keep the desired ID even while its extension is absent or crashed.
        desiredSecondarySidebarViewContainerId: row.desiredSecondarySidebarViewContainerId,
        extensionTreeViewStates: rootState?.extensionTreeViewStates,
        sourceControlViewStates: rootState?.sourceControlViewStates,
        paneLayout: rootState?.paneLayout ?? fallbackPaneLayout(),
    };
    const parsed = sessionStateSchema.safeParse(candidate);
    return parsed.success
        ? { state: parsed.data, isNewRoot: !rootState }
        : { reason: 'invalid_shape' };
}

/**
 * Columns of one stored Session state row, shared by the single and the list read.
 */
export const stateRowColumns = {
    sessionId: sessionViews.sessionId,
    projectId: sessions.projectId,
    workbenchRootProjectId: sessions.workbenchRootProjectId,
    revision: sessionViews.revision,
    stateVersion: sessionViews.stateVersion,
    rootsJson: sessionViews.rootsJson,
    desiredSecondarySidebarViewContainerId: sessionViews.desiredSecondarySidebarViewContainerId,
};

/**
 * The state a Session without a stored row starts from, bound to its current Workbench Root.
 */
export function defaultSessionState(
    database: CaxriDrizzleDatabase,
    sessionId: string,
    terminalIds: readonly string[],
): SessionState {
    const session = database
        .select({
            projectId: sessions.projectId,
            workbenchRootProjectId: sessions.workbenchRootProjectId,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .get();
    return {
        sessionId,
        // No stored row to be stale against, so the first write must declare `0`.
        revision: 0,
        workbenchRootProjectId: session?.workbenchRootProjectId ?? session?.projectId ?? '',
        desiredSecondarySidebarViewContainerId: 'caxri.files',
        paneLayout: defaultSessionPaneLayout(terminalIds),
    };
}
