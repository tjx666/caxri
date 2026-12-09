import type { SessionRecord } from '@caxri/protocol';
import type { BrowserWindow } from 'electron';

import type { DesktopServerConnection } from '../connection/server-connection';
import { PRIMARY_WINDOW_KEY } from '../window-presence-registry';

export interface SessionActivationOptions {
    focusMainWindow: (windowKey?: string) => Promise<BrowserWindow>;
    supervisor: Pick<DesktopServerConnection, 'request'>;
}

/**
 * Closed result of {@link activateSession}: `selected` changed the selection, the other two only focused Caxri.
 */
export type SessionActivationOutcome = 'archived' | 'missing' | 'selected';

/**
 * The longest consult chain the redirect follows; real chains are one or two deep, the cap only stops a corrupt cycle.
 */
const MAX_CONSULT_CREATOR_WALK = 16;

/**
 * The Session an outside activation selects: the Session itself, or for a `consult` its nearest active creator that is
 * not itself a consult. A consult takes no Project tree row while its creator is active; the asking Chat's Delegated
 * Sessions strip is its entry. Selecting the consult would make it appear in the sidebar only until the user moved on
 * (`placeDelegatedSessions` nests the selected consult so the selection stays visible). A consult whose creator is
 * archived or deleted keeps its own selection, as the command palette does.
 */
function activationTargetSession(
    sessions: readonly SessionRecord[],
    session: SessionRecord,
): SessionRecord {
    const activeById = new Map(
        sessions
            .filter((candidate) => candidate.archivedAt === undefined)
            .map((candidate) => [candidate.id, candidate]),
    );
    let target = session;
    for (let depth = 0; depth < MAX_CONSULT_CREATOR_WALK; depth += 1) {
        if (target.createdByRelation !== 'consult') return target;
        const creator = activeById.get(target.createdBySessionId ?? '');
        if (creator === undefined) return target;
        target = creator;
    }
    return session;
}

/**
 * Brings one Session forward from outside the Workbench: a notification click, the menu bar, or a `caxri://` link.
 * Focuses Caxri even when the request has gone stale, then changes selection only after the current Host confirms that
 * the exact Session still exists and remains active. A consult selects the Chat that asked for it instead (see
 * `activationTargetSession`).
 */
export async function activateSession(
    { focusMainWindow, supervisor }: SessionActivationOptions,
    sessionId: string,
): Promise<SessionActivationOutcome> {
    await focusMainWindow();
    const bootstrap = await supervisor.request('app.bootstrap');
    const session = bootstrap.sessions.find((candidate) => candidate.id === sessionId);
    if (session === undefined) return 'missing';
    if (session.archivedAt !== undefined) return 'archived';
    const { ownerWindowKey } = await supervisor.request('session.select', {
        sessionId: activationTargetSession(bootstrap.sessions, session).id,
        windowKey: PRIMARY_WINDOW_KEY,
    });
    // A Session owned by a torn-off window is shown there; raise that window instead of the primary one.
    if (ownerWindowKey) await focusMainWindow(ownerWindowKey);
    return 'selected';
}
