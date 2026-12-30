import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AntigravityUsageAnswer } from '../../agents/providers/antigravity/usage-command';
import { fixture } from './chat-service-fixture';

const usageReading = vi.hoisted(() => ({
    held: undefined as PromiseWithResolvers<AntigravityUsageAnswer> | undefined,
}));

vi.mock('../../agents/providers/antigravity/usage-command', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readAntigravityUsage: () =>
        usageReading.held?.promise ?? Promise.resolve({ status: 'unknown' as const }),
}));

afterEach(() => {
    usageReading.held = undefined;
    vi.unstubAllEnvs();
});

describe('Antigravity ACP commands, in-band errors, and stale model recovery', () => {
    it('advertises native /goal, tracks snapshot.goal while running, and clears it on finish', async () => {
        const { service, terminal, until } = await fixture({ provider: 'antigravity' });
        const ready = await until(
            (snapshot) =>
                snapshot.status === 'ready' &&
                Boolean(snapshot.commands?.some((command) => command.name === 'goal')),
        );
        expect(ready.commands?.find((command) => command.name === 'goal')).toMatchObject({
            name: 'goal',
            goal: true,
        });
        expect(ready.commands?.some((command) => command.name === 'logout')).toBe(false);

        await service.runCommand(terminal.id, 'goal', 'Ship all fixes');
        expect(service.read(terminal.id).goal).toMatchObject({
            objective: 'Ship all fixes',
            status: 'active',
            pausable: false,
        });

        const done = await until(
            (snapshot) => snapshot.turns.length === 1 && snapshot.turns[0].status === 'completed',
        );
        expect(done.goal).toBeUndefined();
    });

    it('hides /compact, marks operation compacting while running, suppresses stale usage_update, and clears context usage', async () => {
        const { service, signals, terminal, until } = await fixture({
            provider: 'antigravity',
        });
        await until(
            (snapshot) =>
                snapshot.status === 'ready' &&
                Boolean(snapshot.commands?.some((command) => command.name === 'compact')),
        );

        await service.send(terminal.id, { text: 'hello' });
        const afterFirst = await until(
            (snapshot) => snapshot.turns.length === 1 && snapshot.turns[0].status === 'completed',
        );
        expect(afterFirst.usage?.totalTokens).toBe(850);

        await service.runCommand(terminal.id, 'compact');
        const duringCompact = service.read(terminal.id);
        expect(duringCompact.operation).toBe('compacting');
        expect(duringCompact.operationStartedAt).toBeTypeOf('number');
        expect(
            duringCompact.items
                .filter((item) => item.type === 'userMessage')
                .map((item) => item.text),
        ).toEqual(['hello']);

        const afterCompact = await until(
            (snapshot) => snapshot.turns.length === 2 && snapshot.turns[1].status === 'completed',
        );
        expect(afterCompact.operation).toBeUndefined();
        expect(afterCompact.usage).toBeUndefined();
        expect(
            afterCompact.items
                .filter((item) => item.type === 'userMessage')
                .map((item) => item.text),
        ).toEqual(['hello']);
        expect(
            afterCompact.items.some((item) => item.type === 'notice' && item.kind === 'compacted'),
        ).toBe(true);
        const phases = signals.map((signal) => signal.phase);
        expect(phases).toContain('compactionStarted');
        expect(phases.indexOf('compactionStarted')).toBeLessThan(
            phases.indexOf('compactionFinished'),
        );
    });

    it('preserves context usage when /compact replies Nothing to compact', async () => {
        const { service, terminal, until } = await fixture({ provider: 'antigravity' });
        await until(
            (snapshot) =>
                snapshot.status === 'ready' &&
                Boolean(snapshot.commands?.some((command) => command.name === 'compact')),
        );
        await service.send(terminal.id, { text: 'hello' });
        const afterFirst = await until(
            (snapshot) => snapshot.turns.length === 1 && snapshot.turns[0].status === 'completed',
        );
        expect(afterFirst.usage?.totalTokens).toBe(850);

        await service.runCommand(terminal.id, 'compact', 'noop');
        const afterNoOp = await until(
            (snapshot) => snapshot.turns.length === 2 && snapshot.turns[1].status === 'completed',
        );
        expect(afterNoOp.usage?.totalTokens).toBe(850);
        expect(
            afterNoOp.items.some((item) => item.type === 'notice' && item.kind === 'compacted'),
        ).toBe(false);
    });

    it('promotes in-band warning error chunks to failed turns and detects quota warnings', async () => {
        const { service, terminal, until } = await fixture({ provider: 'antigravity' });
        await until((snapshot) => snapshot.status === 'ready');

        await service.send(terminal.id, { text: 'trigger in-band error' });
        const failed = await until(
            (snapshot) => snapshot.turns.length === 1 && snapshot.turns[0].status === 'failed',
        );
        expect(failed.items).toContainEqual(
            expect.objectContaining({
                type: 'notice',
                kind: 'error',
                message: 'NOT_FOUND (code 404): Requested entity was not found.',
            }),
        );

        await service.send(terminal.id, { text: 'trigger in-band quota' });
        const quotaFailed = await until(
            (snapshot) => snapshot.turns.length === 2 && snapshot.turns[1].status === 'failed',
        );
        const quotaNotice = quotaFailed.items.findLast(
            (item) => item.type === 'notice' && item.kind === 'error',
        );
        expect(quotaNotice).toMatchObject({
            type: 'notice',
            kind: 'error',
            usageLimit: { window: 'unknown' },
        });
    });

    it('recycles an idle Antigravity process once when set_config_option rejects with Unknown model ID', async () => {
        const flagDirectory = mkdtempSync(join(tmpdir(), 'caxri-agy-stale-'));
        try {
            vi.stubEnv(
                'FAKE_ANTIGRAVITY_STALE_MODEL_ONCE_FILE',
                join(flagDirectory, 'stale-model-rejected'),
            );
            const { service, terminal, until } = await fixture({
                provider: 'antigravity',
            });
            await until((snapshot) => snapshot.status === 'ready');

            await service.configure(terminal.id, { model: 'gemini-fake-pro' });
            const switched = await until((snapshot) => snapshot.model === 'gemini-fake-pro');
            expect(switched.status).toBe('ready');
            expect(switched.model).toBe('gemini-fake-pro');
        } finally {
            rmSync(flagDirectory, { recursive: true, force: true });
        }
    });

    it("starts on the model and effort its launch names, such as a delegation binding's", async () => {
        const { service, terminal, until } = await fixture({
            provider: 'antigravity',
            launchArgs: ['--model', 'gemini-fake-pro', '--effort', 'low'],
        });
        const ready = await until((snapshot) => snapshot.status === 'ready');
        expect(ready).toMatchObject({ model: 'gemini-fake-pro', effort: 'low' });

        // A picker switch is the Chat's own choice and outlives the launch's on restart.
        await service.configure(terminal.id, { effort: 'medium' });
        await until((snapshot) => snapshot.effort === 'medium');
        await service.restart(terminal.id);
        const restarted = await until(
            (snapshot) => snapshot.status === 'ready' && snapshot.effort === 'medium',
        );
        expect(restarted.model).toBe('gemini-fake-pro');
    });

    it('recovers after two consecutive empty-model opens with backoff', async () => {
        const flagDirectory = mkdtempSync(join(tmpdir(), 'caxri-agy-empty-models-'));
        try {
            vi.stubEnv(
                'FAKE_ANTIGRAVITY_EMPTY_MODELS_COUNT_FILE',
                join(flagDirectory, 'empty-models-count'),
            );
            vi.stubEnv('FAKE_ANTIGRAVITY_EMPTY_MODELS_COUNT', '2');
            const startedAt = Date.now();
            const { service, terminal, until, sessionOpens, logWrite } = await fixture({
                provider: 'antigravity',
                emptyModelsRetryDelaysMs: [40, 80],
            });
            const recovered = await until((snapshot) => snapshot.status === 'ready');
            expect(Date.now() - startedAt).toBeGreaterThanOrEqual(100);
            expect(recovered.model).toBe('gemini-fake-flash');
            expect(recovered.models?.length).toBeGreaterThan(0);
            expect((await sessionOpens()).map((open) => open.method)).toEqual([
                'session/new',
                'session/new',
                'session/new',
            ]);
            const recycles = logWrite.mock.calls.filter(
                ([, event, entry]) =>
                    event === 'agent_chat.process_recycled' &&
                    entry?.fields?.reason === 'empty_models',
            );
            expect(recycles).toHaveLength(2);

            await service.send(terminal.id, { text: 'hello after recovery' });
            const done = await until(
                (snapshot) =>
                    snapshot.turns.length === 1 && snapshot.turns[0].status === 'completed',
            );
            expect(done.turns[0].status).toBe('completed');
        } finally {
            rmSync(flagDirectory, { recursive: true, force: true });
        }
    });

    it('fails startup as models_unavailable after exhausting backoff retries', async () => {
        vi.stubEnv('FAKE_ANTIGRAVITY_EMPTY_MODELS_ALWAYS', '1');
        const { until, sessionOpens, logWrite } = await fixture({
            provider: 'antigravity',
            emptyModelsRetryDelaysMs: [20, 40],
        });
        const failed = await until((snapshot) => snapshot.status === 'failed');
        expect(failed.failure).toMatchObject({ reason: 'models_unavailable' });
        expect(failed.models).toEqual([]);
        expect((await sessionOpens()).map((open) => open.method)).toEqual([
            'session/new',
            'session/new',
            'session/new',
        ]);
        const recycles = logWrite.mock.calls.filter(
            ([, event, entry]) =>
                event === 'agent_chat.process_recycled' && entry?.fields?.reason === 'empty_models',
        );
        expect(recycles).toHaveLength(2);
    });

    it('cancels empty-model backoff immediately when closed without spawning another process', async () => {
        vi.stubEnv('FAKE_ANTIGRAVITY_EMPTY_MODELS_ALWAYS', '1');
        const { service, terminal, sessionOpens, logWrite } = await fixture({
            provider: 'antigravity',
            emptyModelsRetryDelaysMs: [5_000],
        });
        service.read(terminal.id);
        await vi.waitFor(() => {
            expect(
                logWrite.mock.calls.some(
                    ([, event, entry]) =>
                        event === 'agent_chat.process_recycled' &&
                        entry?.fields?.reason === 'empty_models',
                ),
            ).toBe(true);
        });
        const closeStartedAt = Date.now();
        await service.close(terminal.id);
        expect(Date.now() - closeStartedAt).toBeLessThan(1_000);
        expect((await sessionOpens()).map((open) => open.method)).toEqual(['session/new']);
    });

    it('holds idle compaction when only the Chat model quota group is exhausted', async () => {
        const resetsAt = Date.now() + 30 * 60_000;
        const reading = Promise.withResolvers<AntigravityUsageAnswer>();
        reading.resolve({
            status: 'signedIn',
            limit: {
                observedAt: Date.now(),
                windows: [
                    {
                        group: 'Gemini',
                        scope: 'weekly',
                        windowMinutes: 10_080,
                        usedPercent: 100,
                        resetsAt,
                    },
                    {
                        group: 'Claude & GPT',
                        scope: 'weekly',
                        windowMinutes: 10_080,
                        usedPercent: 20,
                        resetsAt: resetsAt + 60_000,
                    },
                ],
            },
        });
        usageReading.held = reading;

        const { service, terminal, until } = await fixture({ provider: 'antigravity' });
        await until(
            (snapshot) =>
                snapshot.status === 'ready' &&
                Boolean(snapshot.commands?.some((command) => command.name === 'compact')),
        );
        await service.send(terminal.id, { text: 'hello' });
        const afterFirst = await until(
            (snapshot) => snapshot.turns.length === 1 && snapshot.turns[0].status === 'completed',
        );
        expect(afterFirst.model).toBe('gemini-fake-flash');

        const launchId = service.idleLaunchId(terminal.id, true)!;
        expect(launchId).toBeTruthy();
        await expect(service.compactIdle(terminal.id, launchId, 'idle')).resolves.toBe(
            'usageLimited',
        );
        expect(service.read(terminal.id).idleCompactionHold).toEqual({
            lastResponseAt: afterFirst.usage?.lastResponseAt,
            resetsAt,
        });
    });

    it('recycles once on session/new when opening commands omit /compact and logs the recycle', async () => {
        const flagDirectory = mkdtempSync(join(tmpdir(), 'caxri-agy-missing-compact-new-'));
        try {
            vi.stubEnv(
                'FAKE_ANTIGRAVITY_OMIT_COMPACT_ONCE_FILE',
                join(flagDirectory, 'omit-compact-once'),
            );
            const { logWrite, sessionOpens, until } = await fixture({ provider: 'antigravity' });
            const ready = await until(
                (snapshot) =>
                    snapshot.status === 'ready' &&
                    Boolean(snapshot.commands?.some((command) => command.name === 'compact')),
            );
            expect(ready.commands?.some((command) => command.name === 'compact')).toBe(true);
            expect((await sessionOpens()).map((open) => open.method)).toEqual([
                'session/new',
                'session/new',
            ]);
            const recycleCalls = logWrite.mock.calls.filter(
                ([level, event]) => level === 'warn' && event === 'agent_chat.process_recycled',
            );
            expect(recycleCalls).toHaveLength(1);
            expect(recycleCalls[0]?.[2]?.fields).toMatchObject({
                provider: 'antigravity',
                reason: 'missing_compact',
                commandCount: 2,
            });
        } finally {
            rmSync(flagDirectory, { recursive: true, force: true });
        }
    });

    it('recycles once on session/load when opening commands omit /compact while preserving model and effort', async () => {
        const flagDirectory = mkdtempSync(join(tmpdir(), 'caxri-agy-missing-compact-load-'));
        try {
            const { logWrite, service, sessionOpens, terminal, until } = await fixture({
                provider: 'antigravity',
            });
            await until((snapshot) => snapshot.status === 'ready');
            await service.configure(terminal.id, { model: 'gemini-fake-pro', effort: 'low' });
            await until(
                (snapshot) => snapshot.model === 'gemini-fake-pro' && snapshot.effort === 'low',
            );
            await service.send(terminal.id, { text: 'bind conversation' });
            await until(
                (snapshot) =>
                    snapshot.turns.length === 1 && snapshot.turns[0].status === 'completed',
            );

            vi.stubEnv(
                'FAKE_ANTIGRAVITY_OMIT_COMPACT_ONCE_FILE',
                join(flagDirectory, 'omit-compact-once'),
            );
            await service.restart(terminal.id);
            const recovered = await until(
                (snapshot) =>
                    snapshot.status === 'ready' &&
                    snapshot.model === 'gemini-fake-pro' &&
                    snapshot.effort === 'low' &&
                    Boolean(snapshot.commands?.some((command) => command.name === 'compact')),
            );
            expect(recovered.model).toBe('gemini-fake-pro');
            expect(recovered.effort).toBe('low');
            expect((await sessionOpens()).map((open) => open.method)).toEqual([
                'session/new',
                'session/load',
                'session/load',
            ]);
            const recycleCalls = logWrite.mock.calls.filter(
                ([level, event]) => level === 'warn' && event === 'agent_chat.process_recycled',
            );
            expect(recycleCalls).toHaveLength(1);
            expect(recycleCalls[0]?.[2]?.fields).toMatchObject({
                provider: 'antigravity',
                reason: 'missing_compact',
                commandCount: 2,
            });
        } finally {
            rmSync(flagDirectory, { recursive: true, force: true });
        }
    });

    it('opens ready after one recycle when /compact stays omitted', async () => {
        vi.stubEnv('FAKE_ANTIGRAVITY_OMIT_COMPACT_ALWAYS', '1');
        const { logWrite, sessionOpens, until } = await fixture({ provider: 'antigravity' });
        const ready = await until((snapshot) => snapshot.status === 'ready');
        expect(ready.commands?.some((command) => command.name === 'compact')).toBe(false);
        expect((await sessionOpens()).map((open) => open.method)).toEqual([
            'session/new',
            'session/new',
        ]);
        const recycleCalls = logWrite.mock.calls.filter(
            ([level, event]) => level === 'warn' && event === 'agent_chat.process_recycled',
        );
        expect(recycleCalls).toHaveLength(1);
    });

    it('restores the compacted notice and drops stale pre-compaction usage on session/load replay', async () => {
        const { service, terminal, until } = await fixture({ provider: 'antigravity' });
        await until(
            (snapshot) =>
                snapshot.status === 'ready' &&
                Boolean(snapshot.commands?.some((command) => command.name === 'compact')),
        );
        await service.send(terminal.id, { text: 'hello' });
        await until(
            (snapshot) => snapshot.turns.length === 1 && snapshot.turns[0].status === 'completed',
        );
        await service.runCommand(terminal.id, 'compact');
        await until(
            (snapshot) => snapshot.turns.length === 2 && snapshot.turns[1].status === 'completed',
        );

        await service.restart(terminal.id);
        const restarted = await until((snapshot) => snapshot.status === 'ready');
        expect(restarted.usage).toBeUndefined();
        expect(
            restarted.items.filter((item) => item.type === 'userMessage').map((item) => item.text),
        ).toEqual(['hello']);
        expect(
            restarted.items.some((item) => item.type === 'notice' && item.kind === 'compacted'),
        ).toBe(true);

        await service.send(terminal.id, { text: 'after compact' });
        await until(
            (snapshot) => snapshot.turns.length === 3 && snapshot.turns[2].status === 'completed',
        );
        await service.restart(terminal.id);
        const reopened = await until((snapshot) => snapshot.status === 'ready');
        expect(reopened.usage?.totalTokens).toBe(850);
        const compactedIndex = reopened.items.findIndex(
            (item) => item.type === 'notice' && item.kind === 'compacted',
        );
        const followUpIndex = reopened.items.findIndex(
            (item) => item.type === 'userMessage' && item.text === 'after compact',
        );
        expect(compactedIndex).toBeGreaterThan(-1);
        expect(followUpIndex).toBeGreaterThan(compactedIndex);
    });

    it('keeps usage and omits compacted notice when replaying a no-op or in-band error /compact', async () => {
        const noOp = await fixture({ provider: 'antigravity' });
        await noOp.until(
            (snapshot) =>
                snapshot.status === 'ready' &&
                Boolean(snapshot.commands?.some((command) => command.name === 'compact')),
        );
        await noOp.service.send(noOp.terminal.id, { text: 'hello' });
        await noOp.until(
            (snapshot) => snapshot.turns.length === 1 && snapshot.turns[0].status === 'completed',
        );
        await noOp.service.runCommand(noOp.terminal.id, 'compact', 'noop');
        await noOp.until(
            (snapshot) => snapshot.turns.length === 2 && snapshot.turns[1].status === 'completed',
        );
        await noOp.service.restart(noOp.terminal.id);
        const replayedNoOp = await noOp.until((snapshot) => snapshot.status === 'ready');
        expect(replayedNoOp.usage?.totalTokens).toBe(850);
        expect(
            replayedNoOp.items.some((item) => item.type === 'notice' && item.kind === 'compacted'),
        ).toBe(false);

        const failed = await fixture({ provider: 'antigravity' });
        await failed.until(
            (snapshot) =>
                snapshot.status === 'ready' &&
                Boolean(snapshot.commands?.some((command) => command.name === 'compact')),
        );
        await failed.service.send(failed.terminal.id, { text: 'hello' });
        await failed.until(
            (snapshot) => snapshot.turns.length === 1 && snapshot.turns[0].status === 'completed',
        );
        await failed.service.runCommand(failed.terminal.id, 'compact', 'in-band error');
        await failed.until(
            (snapshot) => snapshot.turns.length === 2 && snapshot.turns[1].status === 'failed',
        );
        await failed.service.restart(failed.terminal.id);
        const replayedFailed = await failed.until((snapshot) => snapshot.status === 'ready');
        expect(
            replayedFailed.items.some(
                (item) => item.type === 'notice' && item.kind === 'compacted',
            ),
        ).toBe(false);
    });

    it('marks non-control commands steerable so /review-pr steers inline while /compact stays queued', async () => {
        const { service, terminal, until } = await fixture({ provider: 'antigravity' });
        const ready = await until(
            (snapshot) =>
                snapshot.status === 'ready' &&
                Boolean(snapshot.commands?.some((command) => command.name === 'review-pr')),
        );
        expect(ready.commands?.find((command) => command.name === 'review-pr')).toMatchObject({
            name: 'review-pr',
            steerable: true,
        });
        expect(
            ready.commands?.find((command) => command.name === 'compact')?.steerable,
        ).toBeUndefined();
        expect(
            ready.commands?.find((command) => command.name === 'goal')?.steerable,
        ).toBeUndefined();

        await service.send(terminal.id, { text: 'slow please' });
        await until((snapshot) => snapshot.activeTurnId !== undefined);
        await service.send(terminal.id, { text: '/review-pr check the diff' }, 'steer');
        const steered = await until(
            (snapshot) => snapshot.turns.length === 1 && !snapshot.activeTurnId,
        );
        expect(steered.queue ?? []).toEqual([]);
        expect(steered.items.filter((item) => item.type === 'userMessage')).toMatchObject([
            { text: 'slow please' },
            { text: '/review-pr check the diff', delivery: 'steered' },
        ]);

        await service.send(terminal.id, { text: 'slow again' });
        await until(
            (snapshot) => snapshot.turns.length === 2 && snapshot.activeTurnId !== undefined,
        );
        await service.runCommand(terminal.id, 'compact');
        expect(service.read(terminal.id).queue).toMatchObject([
            { text: '/compact', command: { name: 'compact' } },
        ]);
        await service.send(terminal.id, { text: 'finish' }, 'steer');
        await until((snapshot) => snapshot.turns.length === 3 && !snapshot.activeTurnId);
    });
});
