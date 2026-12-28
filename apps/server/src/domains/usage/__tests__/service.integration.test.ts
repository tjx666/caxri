import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type { StructuredLogger } from '@caxri/system';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { agentProviders } from '../../agents';
import { CaxriDatabase } from '../../db';
import { LEDGER_READ_MIN_INTERVAL_MS } from '../ledger-read-throttle';
import { DORMANT_RECHECK_MS } from '../ledger-sync/dormant-rows';
import { UsageTranscriptLocator } from '../scanner';
import { UsageService } from '../service';

const T0 = Date.parse('2026-03-01T10:00:00.000Z');

function claudeLine(id: string, output: number, model = 'claude-x') {
    return `${JSON.stringify({
        type: 'assistant',
        timestamp: new Date(T0).toISOString(),
        requestId: `request-${id}`,
        message: { id, model, usage: { output_tokens: output } },
    })}\n`;
}

async function setup() {
    const temporary = await mkdtemp(join(tmpdir(), 'caxri-usage-service-'));
    const directory = await realpath(temporary);
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const projectRoot = join(directory, 'project');
    await mkdir(projectRoot);
    const environment = { homeDirectory: join(directory, 'home'), variables: {} };
    const database = new CaxriDatabase(join(directory, 'state.db'));
    onTestFinished(() => database.close());
    const project = database.createProject(projectRoot);
    const clock = { now: T0 + 60_000 };
    const service = new UsageService({
        database,
        environment,
        logger: { write: vi.fn() } as unknown as StructuredLogger,
        runner: vi.fn(),
        userDataPath: directory,
        fetch: () => Promise.resolve(new Response('offline', { status: 503 })),
        now: () => clock.now,
    });
    const writeTranscript = async (agentSessionId: string, content: string) => {
        const path = agentProviders.claude.transcriptPath!(
            { agentSessionId, cwd: projectRoot },
            environment,
        );
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, content);
    };
    const bind = (agentSessionId: string) => {
        const { terminal } = database.createSession(project.id, 'claude');
        database.rebindAgentSession(terminal!.id, 'claude', agentSessionId);
        return terminal!.sessionId;
    };
    const writeOutsideTranscript = async (agentSessionId: string, content: string) => {
        const path = join(
            environment.homeDirectory,
            '.claude/projects/outside',
            `${agentSessionId}.jsonl`,
        );
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, content);
    };
    return { service, writeTranscript, writeOutsideTranscript, bind, clock };
}

describe('UsageService', () => {
    /**
     * `claude --resume <id> --fork-session` copies every earlier record, IDs unchanged, into the new conversation's
     * file. Counting both files billed the shared history twice.
     */
    it('counts a message copied into a forked conversation once', async () => {
        const { service, writeTranscript, bind } = await setup();
        const source = '0b6a1f8e-2c3d-4e5f-8a9b-1c2d3e4f5a6b';
        const fork = '1b6a1f8e-2c3d-4e5f-8a9b-1c2d3e4f5a6b';
        await writeTranscript(source, claudeLine('m1', 100));
        // The fork's file is created after its source, which is how the source keeps the copied message.
        await delay(20);
        await writeTranscript(fork, claudeLine('m1', 100) + claudeLine('m2', 50));
        // Binding the fork first makes the first pass scan the copy before its source.
        bind(fork);
        bind(source);

        const report = await service.report({ timeZone: 'UTC', range: 'all', scope: 'caxri' });

        expect(report.totals.tokens.output).toBe(150);
        expect(report.coverage.pendingScans).toBe(0);
    });

    /**
     * A resync finds nearly every transcript unchanged; counting those as pending flashed "Reading 8,000 more
     * transcripts" on the Usage page for the seconds the fingerprint checks took.
     */
    it('counts only changed transcripts as pending when the outside scan resyncs', async () => {
        const { service, writeOutsideTranscript } = await setup();
        const ids = ['2b6a1f8e', '3b6a1f8e', '4b6a1f8e'].map(
            (prefix) => `${prefix}-2c3d-4e5f-8a9b-1c2d3e4f5a6b`,
        );
        await Promise.all(
            ids.map((id, index) => writeOutsideTranscript(id, claudeLine(`m${index}`, 10))),
        );
        const outsideRows = (
            service as unknown as {
                outsideRows: { pendingScans: number; sync(): Promise<void> };
            }
        ).outsideRows;
        const pending: number[] = [];
        let value = 0;
        Object.defineProperty(outsideRows, 'pendingScans', {
            get: () => value,
            set: (next: number) => {
                value = next;
                pending.push(next);
            },
        });
        const sync = () => outsideRows.sync();

        await sync();
        expect(Math.max(...pending)).toBe(3);

        pending.length = 0;
        await delay(20);
        await writeOutsideTranscript(ids[1], claudeLine('m1', 10) + claudeLine('m9', 5));
        await sync();
        expect(Math.max(...pending)).toBe(1);
        expect(pending.at(-1)).toBe(0);
    });

    /**
     * The sidebar cards read one Session each; every read used to relocate and stat every ledger transcript, so the
     * cost grew with total history instead of what was on screen.
     */
    describe('per-Session reads', () => {
        const PRICED = 'claude-sonnet-4-5';
        const id = (prefix: string) => `${prefix}-2c3d-4e5f-8a9b-1c2d3e4f5a6b`;
        const syncSpy = (service: UsageService) =>
            vi.spyOn(service as unknown as { syncLedger(): Promise<void> }, 'syncLedger');
        const rowSyncSpy = (service: UsageService) =>
            vi.spyOn(
                (
                    service as unknown as {
                        sessionRows: { syncRows(rows: unknown[]): Promise<void> };
                    }
                ).sessionRows,
                'syncRows',
            );

        it("syncs a Session's rows once for sequential reads inside the interval, and again after it", async () => {
            const { service, writeTranscript, bind, clock } = await setup();
            const agentSessionId = id('5b6a1f8e');
            await writeTranscript(agentSessionId, claudeLine('m1', 100, PRICED));
            const sessionId = bind(agentSessionId);
            const spy = rowSyncSpy(service);

            const first = await service.sessionCost(sessionId);
            await service.sessionCost(sessionId);
            await service.sessionCost(sessionId);
            await service.sessionCost(sessionId);
            await service.sessionCost(sessionId);
            expect(spy).toHaveBeenCalledTimes(1);
            expect(first?.costUsd).toBeGreaterThan(0);

            await delay(20);
            await writeTranscript(
                agentSessionId,
                claudeLine('m1', 100, PRICED) + claudeLine('m2', 50, PRICED),
            );
            clock.now += LEDGER_READ_MIN_INTERVAL_MS;
            const later = await service.sessionCost(sessionId);
            expect(spy).toHaveBeenCalledTimes(2);
            expect(later!.costUsd).toBeGreaterThan(first!.costUsd!);
        });

        it('picks up a conversation bound inside the interval', async () => {
            const { service, writeTranscript, bind } = await setup();
            const first = id('6b6a1f8e');
            const second = id('7b6a1f8e');
            await writeTranscript(first, claudeLine('m1', 100, PRICED));
            await writeTranscript(second, claudeLine('m2', 70, PRICED));
            const firstSession = bind(first);
            await service.sessionCost(firstSession);

            const secondSession = bind(second);
            const cost = await service.sessionCost(secondSession);

            expect(cost?.costUsd).toBeGreaterThan(0);
        });

        /**
         * Production logs: a full ledger pass over ~3,700 rows ran 2 to 30 seconds, and every per-Session read that
         * arrived meanwhile waited the full one-second report budget on it (p50 1000 ms for the Delegated Sessions
         * strip).
         */
        it('does not wait on a running full ledger pass', async () => {
            const { service, writeTranscript, bind } = await setup();
            const agentSessionId = id('9b6a1f8e');
            await writeTranscript(agentSessionId, claudeLine('m1', 100, PRICED));
            const sessionId = bind(agentSessionId);
            vi.spyOn(
                service as unknown as { syncLedger(): Promise<void> },
                'syncLedger',
            ).mockImplementation(() => new Promise<void>(() => {}));
            // The hung pass never settles, so the report is left pending on purpose.
            // The report resumes after its one-second budget; by then a later test may have closed the database.
            void service.report({ timeZone: 'UTC', range: 'all', scope: 'caxri' }).catch(() => {});

            const startedAt = performance.now();
            const cost = await service.sessionCost(sessionId);
            const summary = await service.delegationSummary(sessionId);

            expect(performance.now() - startedAt).toBeLessThan(500);
            expect(cost?.costUsd).toBeGreaterThan(0);
            expect(summary.isScanPending).toBe(false);
        });

        it('never starts a full ledger pass for a per-Session read', async () => {
            const { service, writeTranscript, bind } = await setup();
            const agentSessionId = id('ab6a1f8e');
            await writeTranscript(agentSessionId, claudeLine('m1', 100, PRICED));
            const sessionId = bind(agentSessionId);
            const spy = syncSpy(service);

            await service.sessionCost(sessionId);
            await service.delegationSummary(sessionId);

            expect(spy).not.toHaveBeenCalled();
        });

        it('shares one row sync between concurrent reads', async () => {
            const { service, writeTranscript, bind } = await setup();
            const agentSessionId = id('bb6a1f8e');
            await writeTranscript(agentSessionId, claudeLine('m1', 100, PRICED));
            const sessionId = bind(agentSessionId);
            const spy = rowSyncSpy(service);

            await Promise.all([
                service.sessionCost(sessionId),
                service.delegationSummary(sessionId),
                service.sessionCost(sessionId),
            ]);

            expect(spy).toHaveBeenCalledTimes(1);
        });

        it('always syncs for the Usage report', async () => {
            const { service, writeTranscript, bind } = await setup();
            const agentSessionId = id('8b6a1f8e');
            await writeTranscript(agentSessionId, claudeLine('m1', 100, PRICED));
            const sessionId = bind(agentSessionId);
            await service.sessionCost(sessionId);
            const spy = syncSpy(service);

            await service.report({ timeZone: 'UTC', range: 'all', scope: 'caxri' });

            expect(spy).toHaveBeenCalledTimes(1);
        });
    });

    /**
     * Production: 155 full passes over ~3,700 rows took p50 6.5 s and up to 85 s although a typical pass rescanned 15
     * rows; every row was still located and stat-ed.
     */
    describe('full ledger pass over dormant history', () => {
        // The global Terminal cap scales with memory down to 32 on a small CI runner, so keep
        // total seeded bindings below that cap.
        const ROWS = 16;
        const MISSING = 8;
        const DAY = 24 * 3_600_000;
        const id = (index: number) =>
            `${index.toString(16).padStart(8, '0')}-2c3d-4e5f-8a9b-1c2d3e4f5a6b`;

        async function seedHistory() {
            const context = await setup();
            const { writeTranscript, bind, clock } = context;
            // The filesystem stamped the transcripts "now"; the service's clock runs three days later.
            clock.now = Date.now() + 3 * DAY;
            for (let index = 0; index < ROWS; index++) {
                // eslint-disable-next-line no-await-in-loop -- seeding order is irrelevant
                await writeTranscript(id(index), claudeLine(`m${index}`, 10));
                bind(id(index));
            }
            for (let index = ROWS; index < ROWS + MISSING; index++) bind(id(index));
            const sync = () =>
                (context.service as unknown as { syncLedger(): Promise<void> }).syncLedger();
            const locate = vi.spyOn(UsageTranscriptLocator.prototype, 'locate');
            return { ...context, sync, locate };
        }

        it('locates each row on the first two passes, then skips dormant and missing ones', async () => {
            const { sync, locate } = await seedHistory();

            await sync();
            expect(locate).toHaveBeenCalledTimes(ROWS + MISSING);
            // The first pass scanned every transcript, so the second confirms them unchanged; the rows with no
            // transcript were already settled as unavailable.
            locate.mockClear();
            await sync();
            expect(locate).toHaveBeenCalledTimes(ROWS);

            locate.mockClear();
            await sync();
            expect(locate).toHaveBeenCalledTimes(0);
        });

        it('checks every row again after the recheck window and finds a conversation resumed meanwhile', async () => {
            const { sync, locate, clock, writeTranscript, service } = await seedHistory();
            await sync();
            await sync();
            await delay(20);
            await writeTranscript(id(7), claudeLine('m7', 10) + claudeLine('extra', 500));

            locate.mockClear();
            await sync();
            expect(locate).toHaveBeenCalledTimes(0);

            clock.now += DORMANT_RECHECK_MS;
            await sync();
            expect(locate).toHaveBeenCalledTimes(ROWS + MISSING);
            // Only the rescanned row is unsettled; the rest are skipped again.
            locate.mockClear();
            await sync();
            expect(locate).toHaveBeenCalledTimes(1);
            const report = await service.report({ timeZone: 'UTC', range: 'all', scope: 'caxri' });
            expect(report.totals.tokens.output).toBe(ROWS * 10 + 500);
        });
    });

    it('persists weeklyLimitActivity across a restarted UsageService', async () => {
        const temporary = await mkdtemp(join(tmpdir(), 'caxri-usage-weekly-'));
        const directory = await realpath(temporary);
        onTestFinished(() => rm(directory, { recursive: true, force: true }));
        const environment = { homeDirectory: join(directory, 'home'), variables: {} };
        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(() => database.close());
        const now = Date.parse('2026-12-23T12:00:00.000Z');
        const resetsAt = now + 7 * 86_400_000;
        const makeService = () =>
            new UsageService({
                database,
                environment,
                logger: { write: vi.fn() } as unknown as StructuredLogger,
                runner: vi.fn(),
                userDataPath: directory,
                fetch: () => Promise.resolve(new Response('offline', { status: 503 })),
                now: () => now,
            });

        const first = makeService();
        (
            first as unknown as {
                live: { observeLimits: (limits: unknown[]) => void };
            }
        ).live.observeLimits([
            {
                provider: 'codex',
                observedAt: now,
                windows: [{ windowMinutes: 10_080, usedPercent: 12, resetsAt, scope: 'weekly' }],
            },
        ]);

        const restarted = makeService();
        const report = await restarted.report({
            timeZone: 'UTC',
            range: '7d',
            provider: 'codex',
            scope: 'caxri',
        });
        expect(report.weeklyLimitActivity).toEqual([
            expect.objectContaining({
                provider: 'codex',
                usedPercent: 12,
                days: [{ date: '2026-12-23', usedPercent: 12 }],
            }),
        ]);
    });

    it('builds a dedicated single-Session report with cache breaks, tools, and plan limits', async () => {
        const { service, writeTranscript, bind, clock } = await setup();
        const agentSessionId = '9b6a1f8e-2c3d-4e5f-8a9b-1c2d3e4f5a6b';
        const line1 = JSON.stringify({
            type: 'assistant',
            timestamp: new Date(T0).toISOString(),
            requestId: 'req-1',
            message: {
                id: 'm1',
                model: 'claude-sonnet-4-5',
                usage: {
                    input_tokens: 100,
                    output_tokens: 40,
                    cache_creation_input_tokens: 10_000,
                    cache_read_input_tokens: 0,
                },
                content: [
                    {
                        type: 'tool_use',
                        id: 'tool-1',
                        name: 'Skill',
                        input: { skill: 'unit-testing' },
                    },
                ],
            },
        });
        const line2 = JSON.stringify({
            type: 'user',
            timestamp: new Date(T0 + 5_000).toISOString(),
            message: {
                role: 'user',
                content: [
                    {
                        type: 'tool_result',
                        tool_use_id: 'tool-1',
                        content: 'x'.repeat(17_000),
                        is_error: false,
                    },
                ],
            },
        });
        await writeTranscript(agentSessionId, `${line1}\n${line2}\n`);
        const sessionId = bind(agentSessionId);
        (
            service as unknown as {
                live: { observeLimits: (limits: unknown[]) => void };
            }
        ).live.observeLimits([
            {
                provider: 'claude',
                observedAt: clock.now,
                planType: 'max',
                windows: [
                    {
                        windowMinutes: 10_080,
                        usedPercent: 30,
                        resetsAt: clock.now + 7 * 86_400_000,
                        scope: 'weekly',
                    },
                ],
            },
        ]);

        const report = await service.sessionReport({
            sessionId,
            timeZone: 'UTC',
            forceRefresh: true,
        });
        expect(report.session.id).toBe(sessionId);
        expect(report.tools.skills).toEqual([{ name: 'unit-testing', count: 1 }]);
        expect(report.tools.largeOutputCalls).toBe(1);
        expect(report.tools.totalOutputBytes).toBe(17_000);
        expect(report.limits.map((limit) => limit.provider)).toEqual(['claude']);
    });
});
