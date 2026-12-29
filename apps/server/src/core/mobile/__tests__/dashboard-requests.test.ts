import type { Principal } from '@caxri/protocol';
import { CAXRI_PROTOCOL_VERSION, CaxriError } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import type { ServerDomainService } from '../../domain-service';
import { invokeMobileDashboardRequest } from '../dashboard-requests';

const pairedPrincipal = (
    deviceId: string,
    projectIds: string[],
): Extract<Principal, { kind: 'paired-device' }> => ({
    kind: 'paired-device',
    id: `paired-device:${deviceId}`,
    deviceId,
    generation: 1,
    role: 'view',
    projectIds,
});

const request = (projectId?: string) => ({
    protocolVersion: CAXRI_PROTOCOL_VERSION,
    id: 'req-1',
    method: 'mobile.dashboard' as const,
    params: projectId ? { projectId } : {},
});

describe('invokeMobileDashboardRequest', () => {
    it('deduplicates concurrent mobile.dashboard reads with identical principal and query, sorting projectIds', async () => {
        const release = Promise.withResolvers<void>();
        const calls: string[] = [];
        const domainService = {
            request: vi.fn(async (method: string) => {
                calls.push(method);
                await release.promise;
                if (method === 'project.queryForPrincipal') return { projects: [] };
                if (method === 'session.queryForPrincipal') return { sessions: [] };
                if (method === 'terminal.queryForPrincipal') return { terminals: [] };
                if (method === 'session.pullRequests') return { pullRequests: {} };
                if (method === 'project.list') return { projects: [] };
                throw new Error(`Unexpected method: ${method}`);
            }),
        } as unknown as ServerDomainService;
        const context = {
            hostDisplayName: 'Mac',
            currentPairedPrincipal: (p: Principal) =>
                p as Extract<Principal, { kind: 'paired-device' }>,
        };

        const first = invokeMobileDashboardRequest(
            request(),
            pairedPrincipal('device-1', ['b', 'a']),
            domainService,
            context,
        );
        const second = invokeMobileDashboardRequest(
            request(),
            pairedPrincipal('device-1', ['a', 'b']),
            domainService,
            context,
        );
        const distinct = invokeMobileDashboardRequest(
            request('a'),
            pairedPrincipal('device-1', ['a', 'b']),
            domainService,
            context,
        );
        release.resolve();
        await Promise.all([first, second, distinct]);
        expect(calls.filter((method) => method === 'session.queryForPrincipal')).toHaveLength(2);
    });

    it('re-checks paired principal authority after awaiting a deduplicated read', async () => {
        const release = Promise.withResolvers<void>();
        let isRevoked = false;
        const domainService = {
            request: vi.fn(async (method: string) => {
                await release.promise;
                if (method === 'project.queryForPrincipal') return { projects: [] };
                if (method === 'session.queryForPrincipal') return { sessions: [] };
                if (method === 'terminal.queryForPrincipal') return { terminals: [] };
                if (method === 'session.pullRequests') return { pullRequests: {} };
                if (method === 'project.list') return { projects: [] };
                throw new Error(`Unexpected method: ${method}`);
            }),
        } as unknown as ServerDomainService;
        const context = {
            hostDisplayName: 'Mac',
            currentPairedPrincipal: (p: Principal) => {
                if (isRevoked) throw new CaxriError('FORBIDDEN', 'Device revoked');
                return p as Extract<Principal, { kind: 'paired-device' }>;
            },
        };
        const pending = invokeMobileDashboardRequest(
            request(),
            pairedPrincipal('device-2', ['p1']),
            domainService,
            context,
        );
        isRevoked = true;
        release.resolve();
        await expect(pending).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('isolates in-flight deduplication by domainService, hostDisplayName, and refreshed principal', async () => {
        const makeService = () => {
            const release = Promise.withResolvers<void>();
            const calls: Array<{ method: string; principal?: Principal }> = [];
            const domainService = {
                request: vi.fn(async (method: string, parameters: { principal?: Principal }) => {
                    calls.push({ method, principal: parameters.principal });
                    await release.promise;
                    if (method === 'project.queryForPrincipal') return { projects: [] };
                    if (method === 'session.queryForPrincipal') return { sessions: [] };
                    if (method === 'terminal.queryForPrincipal') return { terminals: [] };
                    if (method === 'session.pullRequests') return { pullRequests: {} };
                    if (method === 'project.list') return { projects: [] };
                    throw new Error(`Unexpected method: ${method}`);
                }),
            } as unknown as ServerDomainService;
            return { calls, domainService, release };
        };

        const firstService = makeService();
        const secondService = makeService();
        const refreshed = pairedPrincipal('device-3', ['p-refreshed']);
        let current = refreshed;

        const p1 = invokeMobileDashboardRequest(
            request(),
            pairedPrincipal('device-3', ['p-stale']),
            firstService.domainService,
            {
                hostDisplayName: 'Mac A',
                currentPairedPrincipal: () => current,
            },
        );
        const p2 = invokeMobileDashboardRequest(
            request(),
            pairedPrincipal('device-3', ['p-stale']),
            firstService.domainService,
            {
                hostDisplayName: 'Mac B',
                currentPairedPrincipal: () => current,
            },
        );
        current = pairedPrincipal('device-3', ['p-new']);
        const p3 = invokeMobileDashboardRequest(
            request(),
            pairedPrincipal('device-3', ['p-stale']),
            secondService.domainService,
            {
                hostDisplayName: 'Mac A',
                currentPairedPrincipal: () => current,
            },
        );

        firstService.release.resolve();
        secondService.release.resolve();
        const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
        expect(r1).toMatchObject({ hostDisplayName: 'Mac A' });
        expect(r2).toMatchObject({ hostDisplayName: 'Mac B' });
        expect(r3).toMatchObject({ hostDisplayName: 'Mac A' });
        expect(
            firstService.calls.filter((call) => call.method === 'session.queryForPrincipal'),
        ).toHaveLength(2);
        expect(
            firstService.calls.find((call) => call.method === 'session.queryForPrincipal')
                ?.principal,
        ).toMatchObject({ projectIds: ['p-refreshed'] });
        expect(
            secondService.calls.filter((call) => call.method === 'session.queryForPrincipal'),
        ).toHaveLength(1);
        expect(
            secondService.calls.find((call) => call.method === 'session.queryForPrincipal')
                ?.principal,
        ).toMatchObject({ projectIds: ['p-new'] });
    });
});
