import type { MobileDashboardParameters, Principal, ServerRequest } from '@caxri/protocol';
import { CaxriError } from '@caxri/protocol';

import type { ServerDomainService } from '../domain-service';
import {
    buildMobileDashboard,
    buildMobileRecentSessions,
    buildMobileSessionRow,
} from './dashboard';
import { sessionForPrincipal } from './session-management';

type DashboardProjection = Omit<
    Parameters<typeof buildMobileDashboard>[0],
    'projects' | 'pullRequests' | 'query' | 'sessions' | 'terminals' | 'worktreeProjects'
>;

/**
 * The row's pull request and worktree label come from reads Desktop already keeps warm: the cached pull request
 * snapshot (a stale entry refreshes in the background, as for a Desktop poll) and the full Project list.
 */
async function readRowContext(domainService: ServerDomainService, requiresWorktreeProjects = true) {
    const [pullRequests, allProjects] = await Promise.all([
        domainService.request('session.pullRequests', {}),
        requiresWorktreeProjects
            ? domainService.request('project.list', {})
            : Promise.resolve(undefined),
    ]);
    return {
        pullRequests: pullRequests.pullRequests,
        worktreeProjects: allProjects
            ? allProjects.projects
                  // The in-process handler answers full Project records; the union type only narrows per view.
                  .filter(
                      (project) =>
                          'ownerProjectId' in project && project.ownerProjectId !== undefined,
                  )
                  .map(({ id, title }) => ({ id, title }))
            : [],
    };
}

/**
 * The Session home: every Project, Session, and Terminal the principal may see, narrowed to a paired device's granted
 * Projects before projection. A `projectId` outside that set matches no Session.
 */
async function readMobileDashboard(
    domainService: ServerDomainService,
    principal: Principal,
    projection: DashboardProjection,
    query: MobileDashboardParameters,
) {
    const [projects, sessions, terminals, rowContext] = await Promise.all([
        domainService.request('project.queryForPrincipal', {
            principal,
            query: { mode: 'list' },
        }),
        domainService.request('session.queryForPrincipal', {
            principal,
            query: { mode: 'list', activeWithArchivedCreators: true },
        }),
        domainService.request('terminal.queryForPrincipal', {
            principal,
            query: { mode: 'list', activeSessionsOnly: true },
        }),
        readRowContext(domainService),
    ]);
    const grantedProjectIds =
        principal.kind === 'paired-device' ? new Set(principal.projectIds) : undefined;
    const visibleProjects = grantedProjectIds
        ? projects.projects.filter((project) => grantedProjectIds.has(project.id))
        : projects.projects;
    return buildMobileDashboard({
        ...projection,
        ...rowContext,
        projects: visibleProjects,
        query,
        sessions: sessions.sessions,
        terminals: terminals.terminals,
    });
}

const inFlightDashboardReads = new WeakMap<
    ServerDomainService,
    Map<string, Promise<ReturnType<typeof buildMobileDashboard>>>
>();

function readsForService(domainService: ServerDomainService) {
    let reads = inFlightDashboardReads.get(domainService);
    if (!reads) {
        reads = new Map();
        inFlightDashboardReads.set(domainService, reads);
    }
    return reads;
}

function dashboardReadKey(
    principal: Principal,
    hostDisplayName: string,
    query: MobileDashboardParameters,
): string {
    const principalKey =
        principal.kind === 'paired-device'
            ? [
                  principal.kind,
                  principal.deviceId,
                  principal.generation,
                  principal.role,
                  [...principal.projectIds].toSorted((left, right) => left.localeCompare(right)),
              ]
            : [principal.kind];
    return JSON.stringify([principalKey, hostDisplayName, query]);
}

/**
 * One Session as the dashboard projects it, for a deep link or a Session screen refresh. `reauthorize` runs after the
 * reads so a revoke that lands meanwhile is not answered with the Session.
 */
async function showMobileSession(
    domainService: ServerDomainService,
    principal: Extract<Principal, { kind: 'paired-device' }>,
    sessionId: string,
    projection: DashboardProjection,
    reauthorize: () => unknown,
) {
    const session = await sessionForPrincipal(domainService, principal, sessionId);
    const [projects, terminals, rowContext] = await Promise.all([
        domainService.request('project.queryForPrincipal', {
            principal,
            query: { mode: 'show', selector: session.projectId },
        }),
        session.primaryAgentTerminalId
            ? domainService.request('terminal.queryForPrincipal', {
                  principal,
                  query: { mode: 'show', selector: session.primaryAgentTerminalId },
              })
            : domainService.request('terminal.queryForPrincipal', {
                  principal,
                  query: { mode: 'list', sessionId: session.id },
              }),
        readRowContext(domainService, session.workbenchRootProjectId !== session.projectId),
    ]);
    // The home list's own bounds: an archived Session, or one outside the Projects the device may see, has no row.
    if (
        session.archivedAt !== undefined ||
        projects.projects.every((project) => project.id !== session.projectId)
    )
        throw new CaxriError('NOT_FOUND', 'Session not found');
    const projected = buildMobileSessionRow({
        resolveAgentEndpoint: projection.resolveAgentEndpoint,
        ...rowContext,
        projects: projects.projects,
        session,
        sessions: [session],
        terminals: terminals.terminals,
    });
    reauthorize();
    return { session: projected };
}

/**
 * The phone's cross-Project "Recently chatted" list: active Sessions across every granted Project ordered by newest
 * user message (`lastUserMessageAt`), reauthorized after the reads so a concurrent revoke never returns data.
 */
async function readMobileRecentSessions(
    domainService: ServerDomainService,
    principal: Extract<Principal, { kind: 'paired-device' }>,
    projection: Pick<DashboardProjection, 'resolveAgentEndpoint'>,
    reauthorize: () => unknown,
) {
    const [projects, sessions, terminals, rowContext] = await Promise.all([
        domainService.request('project.queryForPrincipal', {
            principal,
            query: { mode: 'list' },
        }),
        domainService.request('session.queryForPrincipal', {
            principal,
            query: { mode: 'list', activeWithArchivedCreators: true },
        }),
        domainService.request('terminal.queryForPrincipal', {
            principal,
            query: { mode: 'list', activeSessionsOnly: true },
        }),
        readRowContext(domainService),
    ]);
    const grantedProjectIds = new Set(principal.projectIds);
    const visibleProjects = projects.projects.filter((project) =>
        grantedProjectIds.has(project.id),
    );
    const result = buildMobileRecentSessions({
        resolveAgentEndpoint: projection.resolveAgentEndpoint,
        ...rowContext,
        projects: visibleProjects,
        sessions: sessions.sessions,
        terminals: terminals.terminals,
    });
    reauthorize();
    return result;
}

/**
 * The dashboard-projected reads: the Session home, one Session's row, and the cross-Project recently chatted list. A
 * paired device must still hold a role that allows the method; Desktop's own principal reads the home with no device
 * role.
 */
export function invokeMobileDashboardRequest(
    request: Extract<
        ServerRequest,
        { method: 'mobile.dashboard' | 'mobile.session.recent' | 'mobile.session.show' }
    >,
    principal: Principal,
    domainService: ServerDomainService,
    context: Pick<DashboardProjection, 'hostDisplayName' | 'resolveAgentEndpoint'> & {
        currentPairedPrincipal: (
            principal: Principal,
            method: string,
        ) => Extract<Principal, { kind: 'paired-device' }>;
    },
) {
    const { currentPairedPrincipal, ...projection } = context;
    if (request.method === 'mobile.dashboard') {
        const paired =
            principal.kind === 'paired-device'
                ? currentPairedPrincipal(principal, request.method)
                : undefined;
        const effectivePrincipal = paired ?? principal;
        const reads = readsForService(domainService);
        const key = dashboardReadKey(
            effectivePrincipal,
            projection.hostDisplayName,
            request.params,
        );
        let pending = reads.get(key);
        if (!pending) {
            const entry: { promise?: Promise<ReturnType<typeof buildMobileDashboard>> } = {};
            entry.promise = (async () => {
                try {
                    return await readMobileDashboard(
                        domainService,
                        effectivePrincipal,
                        { ...projection, deviceRole: paired?.role ?? null },
                        request.params,
                    );
                } finally {
                    if (reads.get(key) === entry.promise) reads.delete(key);
                }
            })();
            pending = entry.promise;
            reads.set(key, pending);
        }
        return (async () => {
            const result = await pending;
            if (paired) currentPairedPrincipal(paired, request.method);
            return result;
        })();
    }
    const paired = currentPairedPrincipal(principal, request.method);
    if (request.method === 'mobile.session.recent')
        return readMobileRecentSessions(domainService, paired, projection, () =>
            currentPairedPrincipal(paired, request.method),
        );
    return showMobileSession(
        domainService,
        paired,
        request.params.sessionId,
        { ...projection, deviceRole: paired.role },
        () => currentPairedPrincipal(paired, request.method),
    );
}
