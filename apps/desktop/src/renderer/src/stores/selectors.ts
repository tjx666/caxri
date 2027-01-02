import { useMemo } from 'react';

import type {
    AgentProvider,
    AppSettings,
    ArchivedTerminal,
    BootstrapState,
    ExtensionTreeViewState,
    PaneLayout,
    ProjectRecord,
    SessionRecord,
    SessionState,
    SourceControlViewState,
    TerminalKind,
    TerminalRecord,
    ThemeTokens,
    ViewContainerId,
} from '@caxri/protocol';
import {
    activeTab,
    defaultDarkThemeId,
    defaultLightThemeId,
    resolveEffectiveTheme,
} from '@caxri/protocol';
import { useShallow } from 'zustand/react/shallow';

import { useCaxriBotStore } from '../features/caxri-bot/bot-client';
import { useSystemColorScheme } from '../hooks/use-system-color-scheme';
import { isPrimaryWorkbenchWindow } from './navigation/navigation-view';
import { useWorkbenchStore } from './workbench';

const NO_TERMINALS: TerminalRecord[] = [];
const NO_ARCHIVED_TERMINALS: ArchivedTerminal[] = [];

const sessionIndexCache = new WeakMap<
    readonly SessionRecord[],
    ReadonlyMap<string, SessionRecord>
>();
const projectIndexCache = new WeakMap<
    readonly ProjectRecord[],
    ReadonlyMap<string, ProjectRecord>
>();
const sessionStateIndexCache = new WeakMap<
    readonly SessionState[],
    ReadonlyMap<string, SessionState>
>();
const terminalIndexCache = new WeakMap<
    readonly TerminalRecord[],
    ReadonlyMap<string, TerminalRecord>
>();
const archivedCountCache = new WeakMap<readonly SessionRecord[], number>();

function sessionsById(sessions: readonly SessionRecord[]): ReadonlyMap<string, SessionRecord> {
    let index = sessionIndexCache.get(sessions);
    if (!index) {
        index = new Map(sessions.map((session) => [session.id, session]));
        sessionIndexCache.set(sessions, index);
    }
    return index;
}

function projectsById(projects: readonly ProjectRecord[]): ReadonlyMap<string, ProjectRecord> {
    let index = projectIndexCache.get(projects);
    if (!index) {
        index = new Map(projects.map((project) => [project.id, project]));
        projectIndexCache.set(projects, index);
    }
    return index;
}

function sessionStatesBySessionId(
    sessionStates: readonly SessionState[],
): ReadonlyMap<string, SessionState> {
    let index = sessionStateIndexCache.get(sessionStates);
    if (!index) {
        const map = new Map<string, SessionState>();
        for (const state of sessionStates) {
            if (!map.has(state.sessionId)) map.set(state.sessionId, state);
        }
        index = map;
        sessionStateIndexCache.set(sessionStates, index);
    }
    return index;
}

function terminalsById(terminals: readonly TerminalRecord[]): ReadonlyMap<string, TerminalRecord> {
    let index = terminalIndexCache.get(terminals);
    if (!index) {
        index = new Map(terminals.map((terminal) => [terminal.id, terminal]));
        terminalIndexCache.set(terminals, index);
    }
    return index;
}

export function selectArchivedSessionCount(bootstrap?: BootstrapState): number {
    const sessions = bootstrap?.sessions;
    if (!sessions) return 0;
    let count = archivedCountCache.get(sessions);
    if (count === undefined) {
        count = 0;
        for (const session of sessions) {
            if (session.archivedAt !== undefined) count += 1;
        }
        archivedCountCache.set(sessions, count);
    }
    return count;
}

export function selectSelectedSession(bootstrap?: BootstrapState): SessionRecord | undefined {
    const selectedId = bootstrap?.selectedSessionId;
    return bootstrap && selectedId ? sessionsById(bootstrap.sessions).get(selectedId) : undefined;
}

/**
 * Falls back to the standalone Project selection so a Project with no Session still highlights.
 */
export function selectSelectedProject(bootstrap?: BootstrapState): ProjectRecord | undefined {
    if (!bootstrap) return undefined;
    const targetProjectId =
        selectSelectedSession(bootstrap)?.projectId ?? bootstrap.selectedProjectId;
    return targetProjectId ? projectsById(bootstrap.projects).get(targetProjectId) : undefined;
}

/**
 * Files, Editor, and Git follow this Project; PrimarySidebar ownership still uses `selectSelectedProject`.
 */
export function selectSelectedWorkbenchProject(
    bootstrap?: BootstrapState,
): ProjectRecord | undefined {
    if (!bootstrap) return undefined;
    const workbenchRootProjectId = selectSelectedSession(bootstrap)?.workbenchRootProjectId;
    return workbenchRootProjectId
        ? projectsById(bootstrap.projects).get(workbenchRootProjectId)
        : undefined;
}

export function selectSessionState(
    bootstrap?: BootstrapState,
    sessionId?: string,
): SessionState | undefined {
    if (!bootstrap) return undefined;
    const targetId = sessionId ?? selectSelectedSession(bootstrap)?.id;
    return targetId ? sessionStatesBySessionId(bootstrap.sessionStates).get(targetId) : undefined;
}

export function selectSessionPaneLayout(
    bootstrap?: BootstrapState,
    sessionId?: string,
): PaneLayout | undefined {
    return selectSessionState(bootstrap, sessionId)?.paneLayout;
}

export function selectSessionActivePaneId(
    bootstrap?: BootstrapState,
    sessionId?: string,
): string | undefined {
    return selectSessionState(bootstrap, sessionId)?.paneLayout.activePaneId;
}

function selectSessionTerminals(bootstrap?: BootstrapState): TerminalRecord[] {
    const sessionId = selectSelectedSession(bootstrap)?.id;
    if (!sessionId) return NO_TERMINALS;
    return (
        bootstrap?.terminals.filter((terminal) => terminal.sessionId === sessionId) ?? NO_TERMINALS
    );
}

/**
 * Non-React read path: the store is the single source of truth for actions and event handlers.
 */
export function getBootstrap(): BootstrapState | undefined {
    return useWorkbenchStore.getState().bootstrap;
}

/**
 * Looks up a Terminal record across both the main Workbench snapshot and Caxri Bot's scoped snapshot so shared Terminal
 * commands (restart, surface switch, input gate, toast recovery) work identically for Caxri Bot's Terminal.
 */
export function getTerminalById(terminalId: string): TerminalRecord | undefined {
    const bootstrap = getBootstrap();
    const terminal = bootstrap ? terminalsById(bootstrap.terminals).get(terminalId) : undefined;
    if (terminal) return terminal;
    const botWorkbench = useCaxriBotStore.getState().workbench;
    return botWorkbench ? terminalsById(botWorkbench.terminals).get(terminalId) : undefined;
}

export function getSelectedSession(): SessionRecord | undefined {
    return selectSelectedSession(getBootstrap());
}

/**
 * File paths belong to a Workbench Project, so mutations reconcile Sessions currently sharing it.
 */
export function getProjectSessionIds(originSessionId: string): string[] {
    const sessions = getBootstrap()?.sessions ?? [];
    const projectId = sessionsById(sessions).get(originSessionId)?.workbenchRootProjectId;
    if (!projectId) return [originSessionId];
    const sessionIds: string[] = [];
    for (const session of sessions) {
        if (session.workbenchRootProjectId === projectId) sessionIds.push(session.id);
    }
    return sessionIds;
}

/**
 * Returns Sessions whose current structured requests still resolve against this Workbench Root.
 */
export function getWorkbenchProjectSessionIds(
    workbenchRootProjectId: string,
    fallbackSessionId?: string,
): string[] {
    const sessionIds = (getBootstrap()?.sessions ?? [])
        .filter((session) => session.workbenchRootProjectId === workbenchRootProjectId)
        .map((session) => session.id);
    return sessionIds.length > 0 ? sessionIds : fallbackSessionId ? [fallbackSessionId] : [];
}

export function getSessionProjectId(sessionId: string): string | undefined {
    const sessions = getBootstrap()?.sessions;
    return sessions ? sessionsById(sessions).get(sessionId)?.workbenchRootProjectId : undefined;
}

export function getSessionState(): SessionState | undefined {
    return selectSessionState(getBootstrap());
}

/**
 * The selected Session's id alone. Unlike {@link useSelectedSession} it does not change when the record's activity or
 * timestamps do, so App-level hooks that only key on the id stay quiet.
 */
export function useSelectedSessionId(): string | undefined {
    return useWorkbenchStore((state) => selectSelectedSession(state.bootstrap)?.id);
}

/**
 * `<sessionId>:<workbenchRootProjectId>` of the selected Session, as one string that only changes when the Session or
 * its Project does.
 */
export function useSelectedSessionScopeKey(): string | undefined {
    return useWorkbenchStore((state) => {
        const session = selectSelectedSession(state.bootstrap);
        return session ? `${session.id}:${session.workbenchRootProjectId}` : undefined;
    });
}

/**
 * The file path of the active work tab, or undefined when it is not a file. A primitive, so it only notifies when the
 * path itself changes.
 */
export function selectActiveFilePath(bootstrap?: BootstrapState): string | undefined {
    const layout = selectSessionState(bootstrap)?.paneLayout;
    const resource = layout ? activeTab(layout)?.resource : undefined;
    return resource?.kind === 'file' ? resource.path : undefined;
}

export function useSelectedSession(): SessionRecord | undefined {
    return useWorkbenchStore((state) => selectSelectedSession(state.bootstrap));
}

/**
 * A Session by id rather than by selection. Required wherever a view may belong to a Session that is mounted but not on
 * screen: a Terminal in a kept-alive Workbench still resolves paths against its own Project root, not the selected
 * Session's (issue #657).
 */
export function useSessionById(sessionId: string | undefined): SessionRecord | undefined {
    const workbenchSession = useWorkbenchStore((state) =>
        sessionId && state.bootstrap
            ? sessionsById(state.bootstrap.sessions).get(sessionId)
            : undefined,
    );
    const botSession = useCaxriBotStore((state) =>
        sessionId && state.workbench
            ? sessionsById(state.workbench.sessions).get(sessionId)
            : undefined,
    );
    return workbenchSession ?? botSession;
}

/**
 * Whether `sessionId` owns at least one Terminal; a boolean, so a subscriber re-renders only when that flips.
 */
export function useHasSessionTerminal(sessionId: string | undefined): boolean {
    return useWorkbenchStore(
        (state) =>
            sessionId !== undefined &&
            (state.bootstrap?.terminals.some((terminal) => terminal.sessionId === sessionId) ??
                false),
    );
}

export function useProjectById(projectId: string | undefined): ProjectRecord | undefined {
    const workbenchProject = useWorkbenchStore((state) =>
        projectId && state.bootstrap
            ? projectsById(state.bootstrap.projects).get(projectId)
            : undefined,
    );
    const botProject = useCaxriBotStore((state) =>
        projectId && state.workbench
            ? projectsById(state.workbench.projects).get(projectId)
            : undefined,
    );
    return workbenchProject ?? botProject;
}

export function useSelectedProject(): ProjectRecord | undefined {
    return useWorkbenchStore((state) => selectSelectedProject(state.bootstrap));
}

export function useSelectedWorkbenchProject(): ProjectRecord | undefined {
    return useWorkbenchStore((state) => selectSelectedWorkbenchProject(state.bootstrap));
}

/**
 * The selected Session's state, or a named Session's when the caller owns more than one at a time. The Workbench keeps
 * recently used Sessions mounted off screen (issue #657), and each of those panes must keep reading its own layout
 * rather than following the selection it no longer holds.
 */
export function useSessionState(sessionId?: string): SessionState | undefined {
    return useWorkbenchStore((state) => selectSessionState(state.bootstrap, sessionId));
}

/**
 * The selected Session's pane layout, or a named Session's when the caller owns more than one at a time. Subscribing to
 * `paneLayout` rather than the whole `SessionState` keeps Workbench panes and tabs quiet when unrelated
 * secondary-sidebar or view-state fields change on the Session.
 */
export function useSessionPaneLayout(sessionId?: string): PaneLayout | undefined {
    return useWorkbenchStore((state) => selectSessionPaneLayout(state.bootstrap, sessionId));
}

/**
 * The active pane id of the selected (or named) Session's layout. Returns a primitive string so pane tab bars only
 * re-render when pane focus moves rather than on secondary-sidebar or sibling-pane updates.
 */
export function useSessionActivePaneId(sessionId?: string): string | undefined {
    return useWorkbenchStore((state) => selectSessionActivePaneId(state.bootstrap, sessionId));
}

/**
 * The two ids a Session-scoped view keys its reads on, and nothing else from the Session.
 *
 * The narrowing is the point. `SessionState` also carries `paneLayout`, which moves on every work-tab switch, so a view
 * that read the whole record re-rendered for a tab change it has no stake in, including while it was hidden, where the
 * user pays for the work and cannot even see the result.
 */
export function useSessionViewScope(): {
    sessionId?: string;
    workbenchRootProjectId?: string;
} {
    return useWorkbenchStore(
        useShallow((state) => {
            const sessionState = selectSessionState(state.bootstrap);
            return {
                sessionId: sessionState?.sessionId,
                workbenchRootProjectId: sessionState?.workbenchRootProjectId,
            };
        }),
    );
}

/**
 * One Source Control view's persisted disclosure and mode state. Same narrowing as {@link useSessionViewScope}: a view
 * subscribes to its own entry, so another view's persisted state moving leaves it alone.
 */
export function useSourceControlViewState(viewId: string): SourceControlViewState | undefined {
    return useWorkbenchStore(
        (state) => selectSessionState(state.bootstrap)?.sourceControlViewStates?.[viewId],
    );
}

/**
 * One extension tree's persisted expansion and selection state, narrowed the same way.
 */
export function useExtensionTreeViewState(viewId: string): ExtensionTreeViewState | undefined {
    return useWorkbenchStore(
        (state) => selectSessionState(state.bootstrap)?.extensionTreeViewStates?.[viewId],
    );
}

/**
 * The Session's durable secondary-sidebar choice, plus whether there is a Session to own one at all. The container
 * surface falls back to a window-local selection when there is not, which is why both travel together.
 */
export function useDesiredSecondarySidebarView(): {
    desiredId?: ViewContainerId;
    hasSession: boolean;
} {
    return useWorkbenchStore(
        useShallow((state) => {
            const sessionState = selectSessionState(state.bootstrap);
            return {
                desiredId: sessionState?.desiredSecondarySidebarViewContainerId,
                hasSession: sessionState !== undefined,
            };
        }),
    );
}

export function useSessionTerminals(): TerminalRecord[] {
    return useWorkbenchStore(useShallow((state) => selectSessionTerminals(state.bootstrap)));
}

export function useTerminal(terminalId: string): TerminalRecord | undefined {
    const workbenchTerminal = useWorkbenchStore((state) =>
        state.bootstrap ? terminalsById(state.bootstrap.terminals).get(terminalId) : undefined,
    );
    const botTerminal = useCaxriBotStore((state) =>
        state.workbench ? terminalsById(state.workbench.terminals).get(terminalId) : undefined,
    );
    return workbenchTerminal ?? botTerminal;
}

/**
 * First active Agent Terminal id for `sessionId` and `provider`. Returns a primitive string so callers ignore unrelated
 * terminal ticks and activity updates.
 */
export function useSessionAgentTerminalId(
    sessionId: string,
    provider: AgentProvider,
): string | undefined {
    return useWorkbenchStore(
        (state) =>
            state.bootstrap?.terminals.find(
                (terminal) =>
                    terminal.sessionId === sessionId &&
                    terminal.kind !== 'shell' &&
                    (terminal.provider ?? terminal.kind) === provider,
            )?.id,
    );
}

const noImportedThemes: readonly ThemeTokens[] = [];

/**
 * Themes saved by Import Theme, which the "Follow system appearance" slots can name.
 */
export function useImportedThemes(): readonly ThemeTokens[] {
    return useWorkbenchStore((state) => state.bootstrap?.importedThemes) ?? noImportedThemes;
}

/**
 * The theme every Workbench surface paints: the persisted `theme.json`, or the light/dark preset paired with the live
 * system appearance while "Follow system appearance" is on (see `resolveEffectiveTheme`).
 */
export function useTheme(): ThemeTokens | undefined {
    const theme = useWorkbenchStore((state) => state.bootstrap?.theme);
    const isFollowingSystem = useWorkbenchStore(
        (state) => state.bootstrap?.settings['workbench.theme.followSystem'],
    );
    const lightThemeId = useWorkbenchStore(
        (state) => state.bootstrap?.settings['workbench.theme.light'],
    );
    const darkThemeId = useWorkbenchStore(
        (state) => state.bootstrap?.settings['workbench.theme.dark'],
    );
    const importedThemes = useImportedThemes();
    const systemScheme = useSystemColorScheme();
    return useMemo(() => {
        if (!theme) return;
        return resolveEffectiveTheme(
            theme,
            {
                'workbench.theme.followSystem': isFollowingSystem === true,
                'workbench.theme.light': lightThemeId ?? defaultLightThemeId,
                'workbench.theme.dark': darkThemeId ?? defaultDarkThemeId,
            },
            systemScheme,
            importedThemes,
        );
    }, [theme, isFollowingSystem, lightThemeId, darkThemeId, systemScheme, importedThemes]);
}

export function useSettings(): AppSettings | undefined {
    return useWorkbenchStore((state) => state.bootstrap?.settings);
}

export function useProjects(): ProjectRecord[] | undefined {
    return useWorkbenchStore((state) => state.bootstrap?.projects);
}

export function useSessions(): SessionRecord[] | undefined {
    return useWorkbenchStore((state) => state.bootstrap?.sessions);
}

/**
 * Primitive count of archived Sessions, so shell chrome such as `PrimarySidebar` never re-renders on active Session
 * switches or activity updates.
 */
export function useArchivedSessionCount(): number {
    return useWorkbenchStore((state) => selectArchivedSessionCount(state.bootstrap));
}

export function useTerminals(): TerminalRecord[] {
    return useWorkbenchStore((state) => state.bootstrap?.terminals ?? NO_TERMINALS);
}

/**
 * Each Terminal's kind by ID. Compared shallowly, so a consumer re-renders when a Terminal is added, removed, or
 * relaunched as another kind, not on every activity or process update `useTerminals` carries.
 */
export function useTerminalKinds(): ReadonlyMap<string, TerminalKind> {
    return useWorkbenchStore(
        useShallow(
            (state) =>
                new Map(
                    (state.bootstrap?.terminals ?? NO_TERMINALS).map((terminal) => [
                        terminal.id,
                        terminal.kind,
                    ]),
                ),
        ),
    );
}

/**
 * Slim Terminal summaries of archived Sessions: Agent kind and Chat identity, no live state.
 */
export function useArchivedTerminals(): ArchivedTerminal[] {
    return useWorkbenchStore(
        (state) => state.bootstrap?.archivedTerminals ?? NO_ARCHIVED_TERMINALS,
    );
}

/**
 * Mirrors the native window's fullscreen state; see `window.fullScreen` in `stores/workbench.ts`.
 */
export function useIsFullScreen(): boolean {
    return useWorkbenchStore((state) => state.isFullScreen);
}

/**
 * True for the primary Workbench window (`windowKey === 'main'`) and false for tear-off secondary windows.
 */
export function useIsPrimaryWindow(): boolean {
    return useWorkbenchStore((state) => isPrimaryWorkbenchWindow(state.bootstrap?.windowKey));
}
