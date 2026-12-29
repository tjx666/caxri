import type {
    AgentChatDefaults,
    AgentChatDefaultsProvider,
    AgentChatSnapshot,
    AgentProvider,
    BootstrapState,
    MethodResult,
    ProjectRecord,
    SessionRecord,
    SessionState,
    TerminalKind,
    TerminalRecord,
} from '@caxri/protocol';
import {
    agentChatDefaultsProviders,
    agentProviderCatalog,
    canUseAgentChat,
    createPaneLayout,
    DEFAULT_SESSION_TITLE,
    initialAgentChatPermission,
    isTopLevelProject,
    openResource,
} from '@caxri/protocol';
import type { QueryClient } from '@tanstack/react-query';

import { environmentOfProject } from '../../lib/environment-routing';
import { caxriQueryKey, queryClient as sharedQueryClient } from '../../queries/client';
import { PULL_REQUESTS_QUERY_KEY } from '../../queries/invalidation-delivery';
import { mergeStructurally } from '../structural-sharing';
import { clearPendingOptimisticSelection } from '../sync/optimistic-selection';
import { useWorkbenchStore } from '../workbench';
import { mutateLocalSnapshot, noteSessionSelection } from '../workbench-environments';
import {
    preserveSingleTerminalPaneLayout,
    registerOptimisticCreation,
} from './optimistic-session-registry';

export {
    pendingOptimisticSessionCreation,
    pendingOptimisticTerminalCreation,
} from './optimistic-session-registry';

type SessionCreateResult = MethodResult<'session.create'>;

interface PreviousSelectionSnapshot {
    openSessionIds: string[] | undefined;
    selectedProjectId: string | undefined;
    selectedSessionId: string | undefined;
}

export interface OptimisticChatSessionHandle {
    readonly sessionId: string;
    readonly terminalId: string;
    settle(created: SessionCreateResult): void;
    rollback(): void;
}

function isChatCapableProvider(kind: TerminalKind | null): kind is AgentProvider {
    return kind !== null && kind !== 'shell' && canUseAgentChat(kind);
}

function isDefaultsProvider(provider: AgentProvider): provider is AgentChatDefaultsProvider {
    return (agentChatDefaultsProviders as readonly string[]).includes(provider);
}

function buildInitialChatSnapshot(
    terminalId: string,
    provider: AgentProvider,
    project: ProjectRecord,
    client: Pick<QueryClient, 'getQueryData'>,
): AgentChatSnapshot {
    const permission = initialAgentChatPermission(provider, project.chatDefaults);
    const defaults = isDefaultsProvider(provider)
        ? client.getQueryData<AgentChatDefaults>(
              caxriQueryKey('agentChat.readDefaults', { provider }),
          )
        : undefined;
    return {
        terminalId,
        revision: 0,
        status: 'starting',
        truncated: false,
        items: [],
        turns: [],
        requests: [],
        ...(permission.permissionMode !== undefined && {
            permissionMode: permission.permissionMode,
        }),
        ...(permission.planMode && { planMode: true }),
        ...(defaults?.model !== undefined && { model: defaults.model }),
        ...(defaults?.effort !== undefined && { effort: defaults.effort }),
        ...(defaults && defaults.models.length > 0 && { models: defaults.models }),
    };
}

function upsertById<Record extends { id: string }>(
    records: readonly Record[],
    incoming: Record,
): Record[] {
    const index = records.findIndex((candidate) => candidate.id === incoming.id);
    if (index === -1) return [...records, incoming];
    return records.map((candidate, current) => (current === index ? incoming : candidate));
}

function upsertSessionState(
    states: readonly SessionState[],
    incoming: SessionState,
): SessionState[] {
    const index = states.findIndex((candidate) => candidate.sessionId === incoming.sessionId);
    if (index === -1) return [...states, incoming];
    const merged = preserveSingleTerminalPaneLayout(states[index], incoming);
    return states.map((candidate, current) => (current === index ? merged : candidate));
}

function commitBootstrapUpdate(updater: (current: BootstrapState) => BootstrapState): void {
    mutateLocalSnapshot(updater);
    useWorkbenchStore.setState((current) =>
        current.bootstrap
            ? { bootstrap: mergeStructurally(current.bootstrap, updater(current.bootstrap)) }
            : current,
    );
}

function seedOrReconcileChatSnapshot(
    snapshot: AgentChatSnapshot,
    client: Pick<QueryClient, 'getQueryData' | 'setQueryData'>,
): void {
    const key = caxriQueryKey('agentChat.read', { terminalId: snapshot.terminalId });
    const existing = client.getQueryData<AgentChatSnapshot>(key);
    // Keep a newer snapshot if live `agentChat.patch` events already advanced the cache past `session.create`'s return.
    if (existing && existing.revision > snapshot.revision) return;
    client.setQueryData(key, snapshot);
}

/**
 * Applies a `session.create` response directly onto the local Workbench store and React Query cache without triggering
 * a full `app.bootstrap` round trip.
 */
export function applyCreatedSessionResult(
    created: SessionCreateResult | undefined,
    options: {
        client?: Pick<QueryClient, 'getQueryData' | 'invalidateQueries' | 'setQueryData'>;
        preserveUserMovedSelection?: boolean;
    } = {},
): void {
    if (!created?.session) return;
    const client = options.client ?? sharedQueryClient;
    if (created.chatSnapshot) seedOrReconcileChatSnapshot(created.chatSnapshot, client);
    commitBootstrapUpdate((current) => {
        const shouldSelect =
            !options.preserveUserMovedSelection ||
            current.selectedSessionId === undefined ||
            current.selectedSessionId === created.session.id;
        if (shouldSelect) clearPendingOptimisticSelection();
        const fallbackSessionState: SessionState = created.sessionState ??
            current.sessionStates.find((state) => state.sessionId === created.session.id) ?? {
                sessionId: created.session.id,
                revision: 0,
                workbenchRootProjectId: created.session.workbenchRootProjectId,
                desiredSecondarySidebarViewContainerId: 'caxri.files',
                paneLayout: created.terminal
                    ? openResource(createPaneLayout(), {
                          kind: 'terminal',
                          terminalId: created.terminal.id,
                      })
                    : createPaneLayout(),
            };
        const windowOpenSessions = created.windowOpenSessions;
        const myOpenSessions =
            windowOpenSessions && current.windowKey
                ? (windowOpenSessions[current.windowKey] ?? [created.session.id])
                : [created.session.id];
        const otherWindowOpenSessionIds =
            windowOpenSessions && current.windowKey
                ? Object.entries(windowOpenSessions)
                      .filter(([key]) => key !== current.windowKey)
                      .flatMap(([, ids]) => ids)
                : current.otherWindowOpenSessionIds;
        return {
            ...current,
            projects: current.projects.map((project) =>
                project.id === created.session.projectId
                    ? {
                          ...project,
                          lastVisitedAt: Math.max(
                              project.lastVisitedAt,
                              created.session.lastVisitedAt,
                          ),
                      }
                    : project,
            ),
            sessions: upsertById(current.sessions, created.session),
            terminals: created.terminal
                ? upsertById(current.terminals, created.terminal)
                : current.terminals,
            sessionStates: upsertSessionState(current.sessionStates, fallbackSessionState),
            ...(otherWindowOpenSessionIds !== undefined && { otherWindowOpenSessionIds }),
            ...(shouldSelect && {
                selectedProjectId: created.session.projectId,
                selectedSessionId: created.session.id,
                openSessionIds: myOpenSessions,
            }),
        };
    });
    void client.invalidateQueries({ queryKey: PULL_REQUESTS_QUERY_KEY });
}

/**
 * Synchronously inserts an optimistic local Chat Session, selects it in the Workbench store, and seeds its initial
 * `agentChat.read` snapshot so `<AgentChatPane>` mounts with a focusable, typable composer on the first frame before
 * `session.create` crosses IPC. Returns `undefined` when the Project lives on an SSH Host or the store is not ready.
 */
export function beginOptimisticChatSessionCreation(
    projectId: string,
    defaultAgent: TerminalKind | null,
    client: Pick<
        QueryClient,
        'getQueryData' | 'invalidateQueries' | 'removeQueries' | 'setQueryData'
    > = sharedQueryClient,
): OptimisticChatSessionHandle | undefined {
    if (!isChatCapableProvider(defaultAgent)) return undefined;
    if (environmentOfProject(projectId) !== undefined) return undefined;
    const bootstrap = useWorkbenchStore.getState().bootstrap;
    if (!bootstrap) return undefined;
    const project = bootstrap.projects.find((candidate) => candidate.id === projectId);
    if (!project || !isTopLevelProject(project) || project.hiddenAt !== undefined) return undefined;

    const sessionId = crypto.randomUUID();
    const terminalId = crypto.randomUUID();
    const now = Date.now();
    const lastVisitedAt =
        Math.max(now, ...bootstrap.sessions.map((session) => session.lastVisitedAt)) + 1;
    const sidebarOrder =
        Math.min(0, ...bootstrap.sessions.map((session) => session.sidebarOrder)) - 1;
    const previousSelection: PreviousSelectionSnapshot = {
        openSessionIds: bootstrap.openSessionIds,
        selectedProjectId: bootstrap.selectedProjectId,
        selectedSessionId: bootstrap.selectedSessionId,
    };

    const optimisticSession: SessionRecord = {
        id: sessionId,
        projectId,
        workbenchRootProjectId: projectId,
        rootPath: project.rootPath,
        createdAt: now,
        lastVisitedAt,
        sessionActivityAt: now,
        sidebarOrder,
        sessionActivityReason: 'created',
        primaryAgentTerminalId: terminalId,
        agentActivityState: 'idle',
        attentionGeneration: 0,
        acknowledgedAttentionGeneration: 0,
        resolvedAttentionGeneration: 0,
        hasUnread: false,
        hasPendingAttention: false,
        title: DEFAULT_SESSION_TITLE,
        titleMode: 'automatic',
    };
    const optimisticTerminal: TerminalRecord = {
        id: terminalId,
        sessionId,
        kind: defaultAgent,
        surface: 'chat',
        provider: defaultAgent,
        cwd: project.rootPath,
        title: agentProviderCatalog[defaultAgent].displayName,
        orderIndex: 0,
        lastAgentProcessState: 'starting',
        lastProcessState: 'starting',
        createdAt: now,
        updatedAt: now,
    };
    const optimisticState: SessionState = {
        sessionId,
        revision: 0,
        workbenchRootProjectId: projectId,
        desiredSecondarySidebarViewContainerId: 'caxri.files',
        paneLayout: openResource(createPaneLayout(), { kind: 'terminal', terminalId }),
    };

    const clearPending = registerOptimisticCreation(sessionId, terminalId);

    client.setQueryData(
        caxriQueryKey('agentChat.read', { terminalId }),
        buildInitialChatSnapshot(terminalId, defaultAgent, project, client),
    );
    clearPendingOptimisticSelection();
    noteSessionSelection(sessionId);
    commitBootstrapUpdate((current) => ({
        ...current,
        projects: current.projects.map((candidate) =>
            candidate.id === projectId ? { ...candidate, lastVisitedAt } : candidate,
        ),
        sessions: [...current.sessions, optimisticSession],
        terminals: [...current.terminals, optimisticTerminal],
        sessionStates: [...current.sessionStates, optimisticState],
        selectedProjectId: projectId,
        selectedSessionId: sessionId,
        openSessionIds: [sessionId],
    }));

    return {
        sessionId,
        terminalId,
        settle(created) {
            clearPending(true);
            applyCreatedSessionResult(created, {
                client,
                preserveUserMovedSelection: true,
            });
        },
        rollback() {
            clearPending(false);
            client.removeQueries({
                queryKey: caxriQueryKey('agentChat.read', { terminalId }),
                exact: true,
            });
            const shouldRestoreSelection =
                useWorkbenchStore.getState().bootstrap?.selectedSessionId === sessionId;
            commitBootstrapUpdate((current) => ({
                ...current,
                sessions: current.sessions.filter((session) => session.id !== sessionId),
                terminals: current.terminals.filter((terminal) => terminal.id !== terminalId),
                sessionStates: current.sessionStates.filter(
                    (state) => state.sessionId !== sessionId,
                ),
                ...(current.selectedSessionId === sessionId && {
                    selectedProjectId: previousSelection.selectedProjectId,
                    selectedSessionId: previousSelection.selectedSessionId,
                    openSessionIds: previousSelection.openSessionIds,
                }),
            }));
            if (shouldRestoreSelection && previousSelection.selectedSessionId !== undefined)
                noteSessionSelection(previousSelection.selectedSessionId);
        },
    };
}
