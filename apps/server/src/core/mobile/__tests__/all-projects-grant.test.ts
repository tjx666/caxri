import { describe, expect, it, vi } from 'vitest';

import { createMemoryMobileDeviceStore } from '../../__tests__/credential-stores.fixture';
import { createAllProjectsGrantFollower, isProjectSetChange } from '../all-projects-grant';
import { MobileDeviceRegistry } from '../device-registry';

const project = (id: string, ownerProjectId?: string) => ({
    id,
    title: id,
    ...(ownerProjectId && { ownerProjectId }),
});

function fixture() {
    let byte = 1;
    const registry = MobileDeviceRegistry.open({
        store: createMemoryMobileDeviceStore(),
        now: () => 1_788_106_000_000,
        random: (bytes: number) => new Uint8Array(bytes).fill(byte++),
    });
    let projects = [project('project-1')];
    const request = vi.fn(() => Promise.resolve({ view: 'desktop' as const, projects }));
    const logger = { write: vi.fn() };
    const follower = createAllProjectsGrantFollower(registry, { request } as never, logger);
    return {
        follower,
        logger,
        registry,
        request,
        setProjects: (next: Array<ReturnType<typeof project>>) => (projects = next),
    };
}

describe('createAllProjectsGrantFollower', () => {
    it('grants a Project added after pairing, skipping worktree Projects', async () => {
        const { follower, logger, registry, setProjects } = fixture();
        const { device } = await registry.pair({
            allProjects: true,
            displayName: 'Phone',
            platform: 'android',
            projectIds: ['project-1'],
        });

        setProjects([project('project-1'), project('play'), project('worktree-1', 'project-1')]);
        follower.follow();
        await follower.settled();

        expect(registry.currentPrincipal(device.deviceId, device.generation)).toMatchObject({
            projectIds: ['project-1', 'play'],
        });
        expect(logger.write).toHaveBeenCalledWith('info', 'mobile_gateway.all_projects_grant', {
            fields: { capped: 0, granted: 1, outcome: 'granted' },
        });
    });

    it('coalesces triggers that arrive during a run into one more read', async () => {
        const { follower, request } = fixture();
        follower.follow();
        follower.follow();
        follower.follow();
        await follower.settled();
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('logs a failed Project read instead of throwing', async () => {
        const { follower, logger, request } = fixture();
        request.mockRejectedValueOnce(new Error('closed'));
        follower.follow();
        await follower.settled();
        expect(logger.write).toHaveBeenCalledWith('warn', 'mobile_gateway.all_projects_grant', {
            fields: { capped: 0, granted: 0, outcome: 'failed' },
        });
    });
});

describe('isProjectSetChange', () => {
    it('matches only full state changes that can add, remove, or hide top-level Projects', () => {
        expect(
            isProjectSetChange({
                event: 'state.changed',
                payload: { kind: 'full', reason: 'project.create' },
            }),
        ).toBe(true);
        expect(
            isProjectSetChange({
                event: 'state.changed',
                payload: { kind: 'full', reason: 'project.delete' },
            }),
        ).toBe(true);
        expect(
            isProjectSetChange({
                event: 'state.changed',
                payload: { kind: 'full', reason: 'project.hide' },
            }),
        ).toBe(true);
        expect(
            isProjectSetChange({
                event: 'state.changed',
                payload: { kind: 'full', reason: 'project.import' },
            }),
        ).toBe(true);
        expect(
            isProjectSetChange({
                event: 'state.changed',
                payload: { kind: 'full', reason: 'unknown' },
            }),
        ).toBe(true);
        expect(
            isProjectSetChange({
                event: 'state.changed',
                payload: { kind: 'full', reason: 'session.select' },
            }),
        ).toBe(false);
        expect(
            isProjectSetChange({
                event: 'state.changed',
                payload: { kind: 'full', reason: 'project.reorder' },
            }),
        ).toBe(false);
        expect(
            isProjectSetChange({
                event: 'state.changed',
                payload: {
                    kind: 'selection',
                    sessionId: 'session-1',
                    projectId: 'project-1',
                    lastVisitedAt: 1,
                },
            }),
        ).toBe(false);
        expect(
            isProjectSetChange({
                event: 'state.changed',
                payload: { kind: 'records', sessionIds: ['session-1'], terminalIds: [] },
            }),
        ).toBe(false);
    });
});
