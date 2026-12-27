import type {
    ArchivedTerminal,
    AutomaticNamingNotice,
    BootstrapState,
    BotIdentity,
    ProjectRecord,
    SessionRecord,
    SessionState,
    TerminalRecord,
    TerminalSubagentSummary,
} from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';

import type { ConfigService } from '../config';
import type { CaxriDatabase } from '../db';
import { classifySessionsForBootstrap } from '../db';
import type { LiveTerminalRecordOptions } from './live-terminal-record';

/**
 * Builds the Workbench read models: the full `app.bootstrap`, targeted `app.records`, and Caxri Bot's scoped snapshot.
 * One builder keeps the three from drifting on which rows a window may see.
 */
export function createWorkbenchSnapshots(dependencies: {
    automaticNamingNotices: () => AutomaticNamingNotice[];
    configuration: ConfigService;
    database: CaxriDatabase;
    liveTerminalRecord: (
        terminal: TerminalRecord,
        options?: LiveTerminalRecordOptions,
    ) => TerminalRecord;
    /**
     * Every Chat's persisted subagent summaries in one read, so a full snapshot does not query once per Chat.
     */
    subagentSummaries: () => ReadonlyMap<string, readonly TerminalSubagentSummary[]>;
    /**
     * Receives one `workbench_snapshot.built` record per snapshot with row counts and build time, never row contents.
     */
    logger?: StructuredLogger;
}) {
    const { configuration, database, liveTerminalRecord } = dependencies;
    function workbenchState(
        projects: ProjectRecord[],
        sessions: SessionRecord[],
        selection: Pick<
            BootstrapState,
            | 'openSessionIds'
            | 'otherWindowOpenSessionIds'
            | 'selectedProjectId'
            | 'selectedSessionId'
        >,
        options: { isBootstrap?: boolean } = {},
    ): BootstrapState {
        const startedAt = performance.now();
        const settings = configuration.getSettings();
        const keybindings = configuration.getKeybindings();
        const theme = configuration.getTheme();
        const archivedSessionIds = new Set(
            sessions.filter((session) => session.archivedAt !== undefined).map(({ id }) => id),
        );
        const openSessionIdSet = new Set([
            ...(selection.openSessionIds ?? []),
            ...(selection.otherWindowOpenSessionIds ?? []),
            ...(selection.selectedSessionId ? [selection.selectedSessionId] : []),
        ]);
        const classification = options.isBootstrap
            ? classifySessionsForBootstrap(sessions, openSessionIdSet, archivedSessionIds)
            : {
                  excludedRetiredConsultIds: new Set<string>(),
                  slimmedSessionIds: new Set<string>(),
              };
        const includedSessions =
            classification.excludedRetiredConsultIds.size === 0
                ? sessions
                : sessions.filter(
                      (session) => !classification.excludedRetiredConsultIds.has(session.id),
                  );
        const visibleSessionIds = new Set(includedSessions.map((session) => session.id));
        const slimTerminalSessionIds = new Set([
            ...archivedSessionIds,
            ...classification.slimmedSessionIds,
        ]);
        // Only keep worktree child Projects that an included non-archived (or open) Session references; top-level
        // Projects always stay. Server authorization still reads the full `projects` table.
        const referencedWorktreeProjectIds = new Set<string>();
        if (options.isBootstrap) {
            for (const session of includedSessions) {
                if (session.archivedAt !== undefined && !openSessionIdSet.has(session.id)) continue;
                referencedWorktreeProjectIds.add(session.projectId);
                referencedWorktreeProjectIds.add(session.workbenchRootProjectId);
            }
        }
        const includedProjects = options.isBootstrap
            ? projects.filter(
                  (project) =>
                      project.ownerProjectId === undefined ||
                      referencedWorktreeProjectIds.has(project.id),
              )
            : projects;
        // A hidden Project's Sessions keep their Terminal and layout rows, but none reaches the Workbench.
        // Archived Sessions, retired `delegated` children, and idle hidden `consult` Sessions keep their record and a
        // slim Terminal summary (Archived Sessions dialog, Command Palette, Side View, and Chat draft retention read
        // them) with no full Terminal row and no `session_state`.
        const terminalRecords: TerminalRecord[] = [];
        const archivedTerminals: ArchivedTerminal[] = [];
        for (const terminal of database.listTerminals()) {
            if (!visibleSessionIds.has(terminal.sessionId)) continue;
            if (slimTerminalSessionIds.has(terminal.sessionId)) {
                archivedTerminals.push({
                    id: terminal.id,
                    kind: terminal.kind,
                    orderIndex: terminal.orderIndex,
                    sessionId: terminal.sessionId,
                    ...(terminal.surface && { surface: terminal.surface }),
                });
            } else terminalRecords.push(terminal);
        }
        const notices = dependencies.automaticNamingNotices();
        const sessionStates = database
            .listSessionStates(terminalRecords, true)
            .filter(
                (state) =>
                    visibleSessionIds.has(state.sessionId) &&
                    !slimTerminalSessionIds.has(state.sessionId),
            );
        const archivedSessionCount = archivedSessionIds.size;
        const subagentsByTerminal = dependencies.subagentSummaries();
        const state: BootstrapState = {
            projects: includedProjects,
            sessions: includedSessions,
            terminals: terminalRecords.map((terminal) =>
                liveTerminalRecord(terminal, { subagentsByTerminal }),
            ),
            archivedTerminals,
            ...selection,
            sessionStates,
            settings: settings.value,
            keybindings: keybindings.value,
            keybindingConflicts: keybindings.conflicts,
            configurationErrors: configuration.getErrors(),
            theme: theme.value,
            importedThemes: theme.imported,
            runtime: { status: 'ready', restartCount: 0 },
            ...(notices.length > 0 && { automaticNamingUnavailable: notices }),
        };
        const durationMs = Math.round(performance.now() - startedAt);
        const worktreeProjects = includedProjects.filter(
            (project) => project.ownerProjectId !== undefined,
        ).length;
        // Row counts only: they show which table dominates a slow `app.bootstrap` without recording any content.
        dependencies.logger?.write('info', logEventCatalog.workbenchSnapshot.built, {
            durationMs,
            fields: {
                archivedSessions: archivedSessionCount,
                excludedProjects: projects.length - includedProjects.length,
                excludedRetiredConsults: classification.excludedRetiredConsultIds.size,
                projects: includedProjects.length,
                sessions: includedSessions.length - archivedSessionCount,
                sessionStates: sessionStates.length,
                archivedTerminals: archivedTerminals.length,
                slimmedSessions: classification.slimmedSessionIds.size,
                terminals: terminalRecords.length,
                worktreeProjects,
                ...(durationMs >= 50 && { approxBytes: JSON.stringify(state).length }),
            },
        });
        return state;
    }
    return {
        /**
         * The Workbench for one window: `selectedSessionId` and `openSessionIds` come from that window's record, with
         * every entry that is archived, deleted, or hidden dropped, because the stored strip is a working set and never
         * the authority on whether a Session exists.
         */
        bootstrap: (windowKey?: string): BootstrapState => {
            const sessions = database.listVisibleSessions();
            const openable = new Set(
                sessions.filter((session) => session.archivedAt === undefined).map(({ id }) => id),
            );
            // A caller without a window (CLI, internal reads) has no strip and no active Session of its own.
            const window = windowKey
                ? database.windowOpenSessions.get(windowKey)
                : { openSessionIds: [], activeSessionId: null };
            const openSessionIds = window.openSessionIds.filter((id) => openable.has(id));
            const selectedSessionId =
                window.activeSessionId !== null && openable.has(window.activeSessionId)
                    ? window.activeSessionId
                    : undefined;
            const selectedProjectId = selectedSessionId
                ? sessions.find((session) => session.id === selectedSessionId)?.projectId
                : undefined;
            return {
                ...workbenchState(
                    database.listVisibleProjects(),
                    sessions,
                    {
                        openSessionIds,
                        otherWindowOpenSessionIds: windowKey
                            ? database.windowOpenSessions
                                  .ownedElsewhere(windowKey)
                                  .filter((id) => openable.has(id))
                            : [],
                        selectedProjectId:
                            selectedProjectId ??
                            database.getAppState('lastSelectedProjectId') ??
                            undefined,
                        selectedSessionId,
                    },
                    { isBootstrap: true },
                ),
                ...(windowKey && { windowKey }),
            };
        },
        /**
         * Targeted refreshes append records the Workbench did not hold yet, so Caxri Bot's own Session and Terminal are
         * withheld here exactly as `bootstrap` withholds them; Caxri Bot's window reads them through `bot.snapshot`
         * instead.
         */
        records: (
            sessionIds: readonly string[],
            terminalIds: readonly string[],
            shouldIncludeSessionStates = false,
        ) => {
            const botSessionId = database.caxriBotRows()?.sessionId;
            const sessions = [...new Set(sessionIds)].flatMap((sessionId) => {
                const session = database.getSession(sessionId);
                return session && session.id !== botSessionId ? [session] : [];
            });
            const terminals = [...new Set(terminalIds)].flatMap((terminalId) => {
                const terminal = database.getTerminal(terminalId);
                return terminal && terminal.sessionId !== botSessionId
                    ? [liveTerminalRecord(terminal)]
                    : [];
            });
            if (!shouldIncludeSessionStates) return { sessions, terminals };
            const sessionStates: SessionState[] = [];
            for (const session of sessions) {
                if (session.archivedAt !== undefined) continue;
                const project = database.getProject(session.projectId);
                if (!project || project.hiddenAt !== undefined) continue;
                sessionStates.push(database.getSessionState(session.id));
            }
            return { sessions, terminals, sessionStates };
        },
        /**
         * Caxri Bot window's Workbench: only Caxri Bot's rows, with its own Session selected so the ordinary Terminal
         * pane treats it as the visible Session.
         */
        bot: (identity: BotIdentity): BootstrapState => {
            const project = database.getProject(identity.projectId);
            const session = database.getSession(identity.sessionId);
            return workbenchState(project ? [project] : [], session ? [session] : [], {
                openSessionIds: [identity.sessionId],
                selectedProjectId: identity.projectId,
                selectedSessionId: identity.sessionId,
            });
        },
    };
}
