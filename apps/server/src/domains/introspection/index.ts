import { homedir } from 'node:os';
import { dirname } from 'node:path';

import type { TerminalRecord } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';

import type { CaxriDatabase } from '../db';
import { LogQueryService } from './logs';
import { RecordQueryService } from './records';

export * from './logs';
export * from './records';

/**
 * Keeps the domain-service composition root small while all introspection sources remain domain-owned.
 */
export function createIntrospectionServices(
    database: CaxriDatabase,
    logger: StructuredLogger,
    presence: { currentSessionId(): string | undefined },
    /**
     * The Workbench's live projection, so CLI queries report the same Runtime-only fields Clients see, such as when a
     * Chat continues after a plan limit resets and whether an Agent only waits on its own background work.
     */
    liveTerminalRecord: (
        terminal: TerminalRecord,
        options?: { includeSubagents?: boolean },
    ) => TerminalRecord,
    keychainBlockedSessionIds: () => ReadonlySet<string>,
) {
    return {
        logs: new LogQueryService(dirname(logger.path)),
        records: new RecordQueryService(
            {
                currentProjectId: () => {
                    const sessionId = presence.currentSessionId();
                    const session = sessionId ? database.getSession(sessionId) : undefined;
                    return (
                        session?.projectId ??
                        database.getAppState('lastSelectedProjectId') ??
                        undefined
                    );
                },
                currentSessionId: () => presence.currentSessionId(),
                // Hidden Projects stay out of CLI queries exactly as they stay out of the Workbench.
                projects: () => database.listVisibleProjects(),
                topLevelProjects: () => database.visibleRecords.listTopLevelProjects(),
                projectById: (id) => database.visibleRecords.getProject(id),
                sessions: () => database.listVisibleSessions(),
                sessionById: (id) => database.visibleRecords.getSession(id),
                activeSessionsWithArchivedCreators: () =>
                    database.visibleRecords.listActiveSessionsWithArchivedCreators(),
                // `RecordQueryService` never exposes `subagents`, so skip the per-terminal SQLite lookup here.
                terminals: () =>
                    database
                        .listTerminals()
                        .map((terminal) =>
                            liveTerminalRecord(terminal, { includeSubagents: false }),
                        ),
                terminalById: (id) => {
                    const terminal = database.getTerminal(id);
                    return terminal && liveTerminalRecord(terminal, { includeSubagents: false });
                },
                terminalsBySessionId: (sessionId) =>
                    database
                        .listTerminals(sessionId)
                        .map((terminal) =>
                            liveTerminalRecord(terminal, { includeSubagents: false }),
                        ),
                activeTerminals: () =>
                    database.visibleRecords
                        .listActiveTerminals()
                        .map((terminal) =>
                            liveTerminalRecord(terminal, { includeSubagents: false }),
                        ),
                workSummaryRows: () => {
                    const rows = database.listWorkSummaryRows();
                    return {
                        ...rows,
                        terminals: rows.terminals.map((terminal) =>
                            liveTerminalRecord(terminal, { includeSubagents: false }),
                        ),
                    };
                },
                keychainBlockedSessionIds,
            },
            homedir(),
        ),
    };
}
