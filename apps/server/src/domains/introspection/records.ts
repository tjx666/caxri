import type {
    Principal,
    ProjectQuery,
    ProjectQueryResult,
    ProjectRecord,
    SessionQuery,
    SessionQueryResult,
    SessionRecord,
    SessionWorkSummary,
    TerminalQuery,
    TerminalQueryResult,
    TerminalRecord,
} from '@caxri/protocol';
import { CaxriError, isTopLevelProject } from '@caxri/protocol';

import { summarizeSessionWork } from '../session';

export interface RecordQuerySource {
    currentProjectId(): string | undefined;
    currentSessionId(): string | undefined;
    projects(): readonly ProjectRecord[];
    topLevelProjects?(): readonly ProjectRecord[];
    projectById?(id: string): ProjectRecord | undefined;
    sessions(): readonly SessionRecord[];
    sessionById?(id: string): SessionRecord | undefined;
    activeSessionsWithArchivedCreators?(): readonly SessionRecord[];
    terminals(): readonly TerminalRecord[];
    terminalById?(id: string): TerminalRecord | undefined;
    terminalsBySessionId?(sessionId: string): readonly TerminalRecord[];
    activeTerminals?(): readonly TerminalRecord[];
    /**
     * Cheaper input for {@link RecordQueryService.workSummary}: only unarchived Sessions and their Terminals, plus the
     * archived creators of those Sessions. Falls back to the full lists when a source does not provide it.
     */
    workSummaryRows?(): {
        archivedSessionIds: ReadonlySet<string>;
        sessions: readonly SessionRecord[];
        terminals: readonly TerminalRecord[];
    };
    /**
     * Sessions with an open Keychain dialog right now, for the menu bar's Needs You list.
     */
    keychainBlockedSessionIds?(): ReadonlySet<string>;
}

interface SelectableRecord {
    id: string;
    projectId?: string;
}

type ScopedPrincipal = Extract<
    Principal,
    { kind: 'agent' | 'delegation-client' | 'extension' | 'paired-device' }
>;

function isScopedPrincipal(principal: Principal): principal is ScopedPrincipal {
    return ['agent', 'delegation-client', 'extension', 'paired-device'].includes(principal.kind);
}

function scopeFor(principal: Principal): ReadonlySet<string> | undefined {
    return isScopedPrincipal(principal) ? new Set(principal.projectIds) : undefined;
}

/**
 * An Agent may start Sessions in any Project the user added (`authorizeDelegationSession`), so it lists every top-level
 * Project and its Sessions beside its own, to find the target and the Sessions it created. Paths stay out of its view.
 * Terminals keep the narrower scope: a Session's receipt names the Terminal an Agent's own task runs in.
 */
function catalogScopeFor(
    principal: Principal,
    topLevelProjects: () => readonly ProjectRecord[],
): ReadonlySet<string> | undefined {
    const scope = scopeFor(principal);
    if (!scope || principal.kind !== 'agent') return scope;
    return new Set([...scope, ...topLevelProjects().map(({ id }) => id)]);
}

/**
 * A paired device lists only the Projects the PrimarySidebar presents at its top level. Auto-registered worktree
 * Projects can never own a Session, so on the mobile Project filter and pickers they were entries the user never added
 * that always filtered to an empty list. Other principals keep the full list; the CLI marks worktree Projects with
 * their `ownerProjectId`.
 */
function listedProjects(
    projects: readonly ProjectRecord[],
    principal: Principal,
): readonly ProjectRecord[] {
    return principal.kind === 'paired-device' ? projects.filter(isTopLevelProject) : projects;
}

function select<T extends SelectableRecord>(
    records: readonly T[],
    selector: string,
    kind: string,
    title: (record: T) => string,
): T {
    const byId = records.find((record) => record.id === selector);
    if (byId) return byId;
    const matches = records.filter((record) => title(record) === selector);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1)
        throw new CaxriError('CONFLICT', `${kind} selector is ambiguous`, {
            candidates: matches.slice(0, 32).map((record) => ({
                id: record.id,
                title: title(record),
                ...(record.projectId && { projectId: record.projectId }),
            })),
        });
    throw new CaxriError('NOT_FOUND', `${kind} selector did not match`);
}

function selectCurrent<T extends { id: string }>(
    records: readonly T[],
    currentId: string | undefined,
    kind: string,
): T {
    if (!currentId) throw new CaxriError('NOT_FOUND', `No current ${kind} is available`);
    const record = records.find(({ id }) => id === currentId);
    if (!record) throw new CaxriError('NOT_FOUND', `Current ${kind} is unavailable`);
    return record;
}

function principalView(principal: Principal): Principal['kind'] {
    return principal.kind;
}

/**
 * Builds path-safe, principal-scoped business records before they cross the Server boundary.
 */
export class RecordQueryService {
    constructor(
        private readonly source: RecordQuerySource,
        private readonly homePath: string,
    ) {}

    /**
     * Human CLI output may identify a Project root without disclosing a path outside the user's HOME. The opaque
     * Project ID still lets callers correlate `list`, `show`, and `current`.
     */
    private projectRootIdentity(path: string, projectId: string): string {
        if (path === this.homePath) return '$HOME';
        if (path.startsWith(`${this.homePath}/`))
            return `$HOME/${path.slice(this.homePath.length + 1)}`;
        return `$PROJECT/${projectId}`;
    }

    private topLevelProjects(): readonly ProjectRecord[] {
        return this.source.topLevelProjects?.() ?? this.source.projects().filter(isTopLevelProject);
    }

    private visibleProjects(scope: ReadonlySet<string> | undefined): readonly ProjectRecord[] {
        return this.source.projects().filter(({ id }) => !scope || scope.has(id));
    }

    private activeSessionsWithArchivedCreators(): readonly SessionRecord[] {
        if (this.source.activeSessionsWithArchivedCreators)
            return this.source.activeSessionsWithArchivedCreators();
        const all = this.source.sessions();
        const creatorIds = new Set(
            all.flatMap((session) =>
                session.archivedAt === undefined && session.createdBySessionId
                    ? [session.createdBySessionId]
                    : [],
            ),
        );
        return all.filter(
            (session) => session.archivedAt === undefined || creatorIds.has(session.id),
        );
    }

    project(query: ProjectQuery, principal: Principal): ProjectQueryResult {
        const scope = catalogScopeFor(principal, () => this.topLevelProjects());
        if (scope && query.mode === 'current')
            throw new CaxriError(
                'FORBIDDEN',
                'Agent current Project requires an endpoint-bound context',
            );
        let selected: readonly ProjectRecord[];
        if (query.mode === 'current') {
            if (this.source.projectById) {
                const currentId = this.source.currentProjectId();
                if (!currentId)
                    throw new CaxriError('NOT_FOUND', 'No current Project is available');
                const record = this.source.projectById(currentId);
                if (!record || (scope && !scope.has(record.id)))
                    throw new CaxriError('NOT_FOUND', 'Current Project is unavailable');
                selected = [record];
            } else {
                selected = [
                    selectCurrent(
                        this.visibleProjects(scope),
                        this.source.currentProjectId(),
                        'Project',
                    ),
                ];
            }
        } else if (query.mode === 'show') {
            const byId = this.source.projectById?.(query.selector);
            selected =
                byId && (!scope || scope.has(byId.id))
                    ? [byId]
                    : [
                          select(
                              this.visibleProjects(scope),
                              query.selector,
                              'Project',
                              ({ title }) => title,
                          ),
                      ];
        } else if (principal.kind === 'paired-device' && this.source.topLevelProjects) {
            selected = this.source.topLevelProjects().filter(({ id }) => !scope || scope.has(id));
        } else {
            selected = listedProjects(this.visibleProjects(scope), principal);
        }
        if (scope)
            return {
                view: principalView(principal) as ScopedPrincipal['kind'],
                projects: selected.map(({ id, title }) => ({ id, title })),
            };
        return {
            view: principalView(principal) as 'desktop' | 'human-cli',
            projects: selected.map(({ id, title, ownerProjectId, rootPath }) => ({
                id,
                title,
                rootPath: this.projectRootIdentity(rootPath, id),
                // Omitted rather than set to null for a top-level Project, so plain output stays two columns wide.
                ...(ownerProjectId !== undefined && { ownerProjectId }),
            })),
        };
    }

    session(query: SessionQuery, principal: Principal): SessionQueryResult {
        const scope = catalogScopeFor(principal, () => this.topLevelProjects());
        if (scope && query.mode === 'current')
            throw new CaxriError(
                'FORBIDDEN',
                'Agent current Session requires an endpoint-bound context',
            );
        const projectFilter = 'projectId' in query ? query.projectId : undefined;
        const isVisible = ({ projectId }: Pick<SessionRecord, 'projectId'>): boolean =>
            (!scope || scope.has(projectId)) && (!projectFilter || projectFilter === projectId);
        let selected: readonly SessionRecord[];
        if (query.mode === 'current') {
            if (this.source.sessionById) {
                const currentId = this.source.currentSessionId();
                if (!currentId)
                    throw new CaxriError('NOT_FOUND', 'No current Session is available');
                const record = this.source.sessionById(currentId);
                if (!record || !isVisible(record))
                    throw new CaxriError('NOT_FOUND', 'Current Session is unavailable');
                selected = [record];
            } else {
                selected = [
                    selectCurrent(
                        this.source.sessions().filter(isVisible),
                        this.source.currentSessionId(),
                        'Session',
                    ),
                ];
            }
        } else if (query.mode === 'show') {
            const byId = this.source.sessionById?.(query.selector);
            selected =
                byId && isVisible(byId)
                    ? [byId]
                    : [
                          select(
                              this.source.sessions().filter(isVisible),
                              query.selector,
                              'Session',
                              ({ title }) => title,
                          ),
                      ];
        } else {
            const sourceSessions = query.activeWithArchivedCreators
                ? this.activeSessionsWithArchivedCreators()
                : this.source.sessions();
            selected = sourceSessions.filter(isVisible);
        }
        return {
            view: principalView(principal),
            sessions: selected.map(
                ({
                    id,
                    projectId,
                    title,
                    archivedAt,
                    createdAt,
                    createdBySessionId,
                    createdByRelation,
                    lastVisitedAt,
                    sessionActivityAt,
                    pinnedAt,
                    pinnedOrder,
                    agentActivityState,
                    primaryAgentTerminalId,
                    attentionGeneration,
                    hasUnread,
                    hasPendingAttention,
                    attentionResolvedAt,
                    turnStartedAt,
                    lastUserMessageAt,
                    lastAttentionKind,
                    workbenchRootProjectId,
                }) => ({
                    id,
                    projectId,
                    title,
                    ...(archivedAt !== undefined && { archivedAt }),
                    createdAt,
                    ...(createdBySessionId !== undefined && { createdBySessionId }),
                    ...(createdByRelation !== undefined && { createdByRelation }),
                    lastVisitedAt,
                    sessionActivityAt,
                    ...(pinnedAt !== undefined && { pinnedAt }),
                    ...(pinnedOrder !== undefined && { pinnedOrder }),
                    agentActivityState,
                    ...(primaryAgentTerminalId !== undefined && { primaryAgentTerminalId }),
                    attentionGeneration,
                    hasUnread,
                    hasPendingAttention,
                    ...(attentionResolvedAt !== undefined && { attentionResolvedAt }),
                    ...(turnStartedAt !== undefined && { turnStartedAt }),
                    ...(lastUserMessageAt !== undefined && { lastUserMessageAt }),
                    ...(lastAttentionKind !== undefined && { lastAttentionKind }),
                    workbenchRootProjectId,
                }),
            ),
        };
    }

    /**
     * Whole-app work counts for the menu bar and the keep-awake decision; see `summarizeSessionWork`.
     */
    workSummary(): SessionWorkSummary {
        const rows = this.source.workSummaryRows?.();
        return summarizeSessionWork({
            projects: this.source.projects(),
            sessions: rows?.sessions ?? this.source.sessions(),
            terminals: rows?.terminals ?? this.source.terminals(),
            ...(rows && { archivedSessionIds: rows.archivedSessionIds }),
            keychainBlockedSessionIds: this.source.keychainBlockedSessionIds?.() ?? new Set(),
        });
    }

    terminal(query: TerminalQuery, principal: Principal): TerminalQueryResult {
        const scope = scopeFor(principal);
        let selected: readonly TerminalRecord[] | undefined;
        if (query.mode === 'show' && this.source.terminalById && this.source.sessionById) {
            const byId = this.source.terminalById(query.selector);
            if (byId && (!query.sessionId || query.sessionId === byId.sessionId)) {
                const owningSession = this.source.sessionById(byId.sessionId);
                if (owningSession && (!scope || scope.has(owningSession.projectId)))
                    selected = [byId];
            }
        }
        if (
            !selected &&
            query.sessionId &&
            this.source.sessionById &&
            this.source.terminalsBySessionId
        ) {
            const owningSession = this.source.sessionById(query.sessionId);
            const visible =
                owningSession && (!scope || scope.has(owningSession.projectId))
                    ? this.source.terminalsBySessionId(query.sessionId)
                    : [];
            selected =
                query.mode === 'list'
                    ? visible
                    : [select(visible, query.selector, 'Terminal', ({ title }) => title)];
        }
        if (!selected) {
            const isActiveOnly = query.mode === 'list' && query.activeSessionsOnly === true;
            const visibleSessionIds = new Set<string>();
            const sourceSessions = isActiveOnly
                ? this.activeSessionsWithArchivedCreators().filter(
                      (session) => session.archivedAt === undefined,
                  )
                : this.source.sessions();
            for (const { id, projectId } of sourceSessions)
                if (!scope || scope.has(projectId)) visibleSessionIds.add(id);
            const sourceTerminals = isActiveOnly
                ? (this.source.activeTerminals?.() ?? this.source.terminals())
                : this.source.terminals();
            const visible = sourceTerminals.filter(
                ({ sessionId }) =>
                    visibleSessionIds.has(sessionId) &&
                    (!query.sessionId || query.sessionId === sessionId),
            );
            selected =
                query.mode === 'list'
                    ? visible
                    : [select(visible, query.selector, 'Terminal', ({ title }) => title)];
        }
        return {
            view: principalView(principal),
            terminals: selected.map(
                ({
                    id,
                    sessionId,
                    kind,
                    provider,
                    title,
                    lastProcessState,
                    failureReason,
                    surface,
                    usageLimitWaitAt,
                    agentOperation,
                }) => ({
                    id,
                    sessionId,
                    kind,
                    ...(provider && { provider }),
                    title,
                    lastProcessState,
                    ...(failureReason && { failureReason }),
                    ...(surface && { surface }),
                    ...(usageLimitWaitAt !== undefined && { usageLimitWaitAt }),
                    ...(agentOperation !== undefined && { agentOperation }),
                }),
            ),
        };
    }
}
