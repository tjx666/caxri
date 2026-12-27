import type { ProjectStatusSummary, ServerEvent } from '@caxri/protocol';
import { defaultAppSettings } from '@caxri/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectStatusService } from '..';
import type { SummaryCacheEntry } from '../carry-over';
import type { WatchOutcome } from '../watch';
import {
    DeliveryWatch,
    DORMANT_AFTER_MS,
    isDormantSession,
    isWatchFresh,
    watchedSessionIds,
} from '../watch';
import {
    checkPayload,
    cleanupProjectStatusFixtures,
    githubOnlyRunner,
    gitSummary,
    logger,
} from './project-status.fixture';

afterEach(cleanupProjectStatusFixtures);

describe('ProjectStatusService delivery watch over every Session', () => {
    async function watchedService(sessionIds: readonly string[], conclusion: () => string) {
        let clock = 1_000_000;
        const timers: Array<{ callback: () => void; delayMs: number }> = [];
        const emitted = vi.fn<(event: ServerEvent) => void>();
        const runner = githubOnlyRunner(() =>
            checkPayload({
                name: 'unit',
                conclusion: conclusion(),
                completedAt: new Date(clock).toISOString(),
            }),
        );
        const service = new ProjectStatusService(
            { summary: () => Promise.resolve(gitSummary) },
            await logger(),
            runner,
            {
                clearTimer: () => {},
                emit: emitted,
                listWatchedSessions: () => sessionIds,
                now: () => clock,
                setTimer: (callback, delayMs) => {
                    timers.push({ callback, delayMs });
                    return { unref: () => {} } as unknown as NodeJS.Timeout;
                },
                settings: () => defaultAppSettings,
            },
        );
        const watchRounds = () => timers.filter((timer) => timer.delayMs >= 60_000);
        /**
         * Advances past every cache TTL and fires the latest watch timer, resolving once the round re-armed.
         */
        const runRound = async (): Promise<void> => {
            clock += 5 * 60_000;
            const armed = watchRounds().length;
            watchRounds().at(-1)!.callback();
            await vi.waitFor(() => expect(watchRounds().length).toBe(armed + 1));
        };
        const alerts = () =>
            emitted.mock.calls
                .map(([event]) => event)
                .filter((event) => event.event === 'projectStatus.alert');
        const ghCalls = (): number =>
            vi.mocked(runner).mock.calls.filter(([command]) => command === 'gh').length;
        return { alerts, ghCalls, runRound, service, timers };
    }

    it('alerts on a failure in a Session the user is not looking at', async () => {
        let conclusion = 'SUCCESS';
        const { alerts, runRound, service } = await watchedService(
            ['session-background'],
            () => conclusion,
        );
        service.startDeliveryWatch();
        await runRound();
        expect(alerts()).toEqual([]);

        conclusion = 'FAILURE';
        await runRound();
        expect(alerts()).toEqual([
            {
                event: 'projectStatus.alert',
                payload: {
                    sessionId: 'session-background',
                    kind: 'check',
                    repository: 'project',
                    branch: 'feature/status',
                    name: 'unit',
                    url: 'https://github.com/example/project/pull/7',
                },
            },
        ]);
        service.dispose();
    });

    it('alerts on a failure first seen already failed when it happened after startup', async () => {
        const { alerts, runRound, service } = await watchedService(
            ['session-background'],
            () => 'FAILURE',
        );
        service.startDeliveryWatch();
        await runRound();
        expect(alerts()).toHaveLength(1);
        service.dispose();
    });

    it('refreshes one Session per repository and branch, and notifies once', async () => {
        let conclusion = 'SUCCESS';
        const { alerts, ghCalls, runRound, service } = await watchedService(
            ['session-a', 'session-b', 'session-c'],
            () => conclusion,
        );
        service.startDeliveryWatch();
        await runRound();
        const firstRound = ghCalls();
        conclusion = 'FAILURE';
        await runRound();
        expect(ghCalls() - firstRound).toBe(firstRound);
        expect(alerts()).toHaveLength(1);
        service.dispose();
    });

    it('fetches nothing while delivery notifications are disabled', async () => {
        const timers: Array<{ callback: () => void; delayMs: number }> = [];
        const runner = githubOnlyRunner(() =>
            checkPayload({ name: 'unit', conclusion: 'FAILURE' }),
        );
        const service = new ProjectStatusService(
            { summary: () => Promise.resolve(gitSummary) },
            await logger(),
            runner,
            {
                clearTimer: () => {},
                listWatchedSessions: () => ['session-background'],
                setTimer: (callback, delayMs) => {
                    timers.push({ callback, delayMs });
                    return { unref: () => {} } as unknown as NodeJS.Timeout;
                },
                settings: () => ({
                    ...defaultAppSettings,
                    'projectStatus.notifications.enabled': false,
                }),
            },
        );
        service.startDeliveryWatch();
        timers.at(-1)!.callback();
        await vi.waitFor(() => expect(timers).toHaveLength(2));
        expect(runner).not.toHaveBeenCalled();
        service.dispose();
    });
});

describe('DeliveryWatch cadence', () => {
    const settledAt = 1_000_000;
    function entry(
        state: 'pending' | 'success',
        overrides: Partial<SummaryCacheEntry> = {},
    ): SummaryCacheEntry {
        return {
            expiresAt: settledAt + 120_000,
            fingerprint: 'head-a',
            value: {
                refreshedAt: settledAt,
                repositories: [
                    {
                        branch: 'feature/status',
                        githubUrl: 'https://github.com/example/project',
                        pullRequest: { state },
                    },
                ],
            } as unknown as ProjectStatusSummary,
            ...overrides,
        };
    }
    const afterTtl = settledAt + 150_000;

    it('lets a settled Session sit out a pending round until the settled cadence comes round', () => {
        expect(isWatchFresh(entry('success'), 'head-a', afterTtl, true)).toBe(true);
        expect(isWatchFresh(entry('success'), 'head-a', settledAt + 180_000, true)).toBe(false);
        expect(isWatchFresh(entry('success'), 'head-a', afterTtl, false)).toBe(false);
    });

    it('never defers a Session whose HEAD moved, which is still running, or whose entry is carried', () => {
        expect(isWatchFresh(entry('success'), 'head-b', afterTtl, true)).toBe(false);
        expect(isWatchFresh(entry('pending'), 'head-a', afterTtl, true)).toBe(false);
        expect(isWatchFresh(entry('success', { expiresAt: 0 }), 'head-a', afterTtl, true)).toBe(
            false,
        );
    });

    it('tells the next round it was armed on the pending delay', async () => {
        const timers: Array<{ callback: () => void; delayMs: number }> = [];
        const rounds: boolean[] = [];
        const watch = new DeliveryWatch({
            clearTimer: () => {},
            isEnabled: () => true,
            listSessions: () => ['session-running'],
            logger: await logger(),
            polledSessionIds: () => new Set(),
            setTimer: (callback, delayMs) => {
                timers.push({ callback, delayMs });
                return { unref: () => {} } as unknown as NodeJS.Timeout;
            },
            summaryOf: () => entry('pending').value,
            watchSession: (_sessionId, _round, isPendingRound): Promise<WatchOutcome> => {
                rounds.push(isPendingRound);
                return Promise.resolve('refreshed');
            },
        });
        const runRound = async (): Promise<void> => {
            const armed = timers.length;
            timers.at(-1)!.callback();
            await vi.waitFor(() => expect(timers).toHaveLength(armed + 1));
        };
        watch.start();
        await runRound();
        await runRound();
        expect(rounds).toEqual([false, true]);
        expect(timers.at(-1)!.delayMs).toBe(60_000);
        watch.dispose();
    });

    it('revisits only running Sessions on the pending cadence and everyone on the settled cadence', async () => {
        const timers: Array<{ callback: () => void; delayMs: number }> = [];
        const visited: string[][] = [];
        let current: string[] = [];
        let clock = settledAt;
        const summaries: Record<string, ProjectStatusSummary | undefined> = {
            running: entry('pending').value,
            settled: entry('success').value,
            unread: undefined,
        };
        const watch = new DeliveryWatch({
            clearTimer: () => {},
            isEnabled: () => true,
            listSessions: () => ['running', 'settled', 'unread'],
            logger: await logger(),
            now: () => clock,
            polledSessionIds: () => new Set(),
            setTimer: (callback, delayMs) => {
                timers.push({ callback, delayMs });
                return { unref: () => {} } as unknown as NodeJS.Timeout;
            },
            summaryOf: (sessionId) => summaries[sessionId],
            watchSession: (sessionId): Promise<WatchOutcome> => {
                current.push(sessionId);
                return Promise.resolve('fresh');
            },
        });
        const runRound = async (advanceMs: number): Promise<void> => {
            clock += advanceMs;
            current = [];
            const armed = timers.length;
            timers.at(-1)!.callback();
            await vi.waitFor(() => expect(timers).toHaveLength(armed + 1));
            visited.push(current);
        };
        watch.start();
        await runRound(0);
        await runRound(60_000);
        await runRound(60_000);
        await runRound(60_000);
        expect(visited).toEqual([
            ['running', 'settled', 'unread'],
            ['running', 'unread'],
            ['running', 'unread'],
            ['running', 'settled', 'unread'],
        ]);
        watch.dispose();
    });
});

const dormancyNow = 10 * DORMANT_AFTER_MS;

function record(id: string, lastTouchedAt: number, archivedAt?: number) {
    return {
        archivedAt,
        createdAt: 0,
        id,
        lastVisitedAt: 0,
        sessionActivityAt: lastTouchedAt,
    };
}

describe('session dormancy', () => {
    it('counts Agent activity, a visit, or creation as touching the Session', () => {
        const old = dormancyNow - DORMANT_AFTER_MS - 1;
        expect(isDormantSession(record('a', old), dormancyNow)).toBe(true);
        expect(
            isDormantSession(
                { ...record('a', old), lastVisitedAt: dormancyNow - 1_000 },
                dormancyNow,
            ),
        ).toBe(false);
        expect(
            isDormantSession({ ...record('a', old), createdAt: dormancyNow - 1_000 }, dormancyNow),
        ).toBe(false);
        expect(isDormantSession(record('a', dormancyNow - DORMANT_AFTER_MS), dormancyNow)).toBe(
            false,
        );
    });

    it('watches only unarchived Sessions touched within the dormancy window', () => {
        expect(
            watchedSessionIds(
                [
                    record('recent', dormancyNow - 60_000),
                    record('dormant', dormancyNow - 2 * DORMANT_AFTER_MS),
                    record('archived', dormancyNow - 60_000, dormancyNow),
                    {
                        ...record('retired-child', dormancyNow - 60_000),
                        createdBySessionId: 'archived',
                        createdByRelation: 'delegated' as const,
                    },
                    {
                        ...record('waiting-child', dormancyNow - 60_000),
                        createdBySessionId: 'archived',
                        createdByRelation: 'delegated' as const,
                        hasPendingAttention: true,
                        lastAttentionKind: 'waiting' as const,
                    },
                    {
                        ...record('pinned-child', dormancyNow - 60_000),
                        createdBySessionId: 'archived',
                        createdByRelation: 'delegated' as const,
                        pinnedAt: dormancyNow,
                    },
                ],
                dormancyNow,
            ),
        ).toEqual(['recent', 'waiting-child', 'pinned-child']);
    });
});
