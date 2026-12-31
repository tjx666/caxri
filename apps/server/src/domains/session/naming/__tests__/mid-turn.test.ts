import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentSnapshot, AppLocale } from '@caxri/protocol';
import { agentChatTextWithPathReferences } from '@caxri/protocol';
import { logEventCatalog, StructuredLogger } from '@caxri/system';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPendingAgentAdapters } from '../../../__tests__/create-test-domain-services';
import * as agentFunctions from '../../../agents';
import { AgentCoordinator, AgentService } from '../../../agents';
import { CaxriDatabase } from '../../../db';
import { SessionAutoNamingService } from '../automatic';
import {
    MAX_MID_TURN_NAMING_ATTEMPTS,
    MID_TURN_NAMING_COOLDOWN_MS,
    MidTurnNamingTracker,
} from '../mid-turn';
import { SessionRenameService } from '../rename';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
    vi.useRealTimers();
    const pending = [...cleanups];
    cleanups.length = 0;
    await Promise.all(pending.map((cleanup) => cleanup()));
    vi.restoreAllMocks();
});

const OPENING_ONLY = { opening: [{ role: 'user' as const, text: 'check this' }], recent: [] };
const WITH_REPLY = {
    opening: [
        { role: 'user' as const, text: 'check this' },
        {
            role: 'assistant' as const,
            text: 'Investigating the webhook retry timeout across payment workers.',
        },
    ],
    recent: [],
};

function namingReasons(log: { mock: { calls: unknown[][] } }) {
    return log.mock.calls
        .filter((call) => call[1] === logEventCatalog.agent.automaticNamingFinished)
        .map((call) => {
            const { reason, trigger } = (call[2] as { fields: { reason: string; trigger: string } })
                .fields;
            return `${trigger}:${reason}`;
        });
}

async function namingFixture(displayLocale?: () => AppLocale) {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-mid-turn-naming-'));
    const database = new CaxriDatabase(join(directory, 'state.db'));
    const projectId = database.createProject(directory).id;
    const created = database.createSession(projectId, 'codex', directory);
    const sessionId = created.session.id;
    const terminalId = created.terminal!.id;
    database.rebindAgentSession(terminalId, 'codex', 'fixture-agent');
    const snapshot = (): AgentSnapshot => ({
        provider: 'codex',
        available: true,
        status: 'running',
        observedAt: Date.now() + 100,
        sessionId: 'fixture-agent',
    });
    const agents = new AgentService(
        undefined,
        createPendingAgentAdapters({
            codex: {
                provider: 'codex',
                renameSession: ({ title }: { title: string }) => Promise.resolve({ title }),
                snapshot: () => Promise.resolve(snapshot()),
            },
        }),
    );
    const logger = new StructuredLogger(join(directory, 'logs'));
    const coordinator = new AgentCoordinator(database, agents, () => {}, logger);
    const renames = new SessionRenameService(database, agents, coordinator, () => {}, logger);
    const service = new SessionAutoNamingService(
        database,
        agents,
        renames,
        { homeDirectory: directory, variables: {} },
        () => true,
        logger,
        undefined,
        displayLocale,
    );
    cleanups.push(async () => {
        await service.close();
        await coordinator.close();
        database.close();
        await logger.flush();
        await rm(directory, { recursive: true, force: true });
    });
    return {
        agents,
        database,
        log: vi.spyOn(logger, 'write'),
        service,
        sessionId,
        terminalId,
        startTurn: () =>
            service.observe({
                provider: 'codex',
                terminalId,
                launchId: 'fixture-launch',
                phase: 'turnStarted',
                agentSessionId: 'fixture-agent',
            }),
        finishTurn: () =>
            service.observe({
                provider: 'codex',
                terminalId,
                launchId: 'fixture-launch',
                phase: 'turnFinished',
                agentSessionId: 'fixture-agent',
            }),
    };
}

describe('MidTurnNamingTracker', () => {
    const signal = {
        provider: 'codex' as const,
        terminalId: 'term-1',
        launchId: 'launch-1',
        phase: 'turnStarted' as const,
        agentSessionId: 'agent-1',
    };

    it('queues replies arriving during the opening attempt and chains once the opening skips', () => {
        const tracker = new MidTurnNamingTracker(8);
        tracker.onTurnStarted('session-1', signal);
        expect(tracker.onReply('session-1', 'term-1', true, 1_000)).toBeUndefined();
        // Calling onTurnStarted with the same signal during settle retries preserves replyPending.
        tracker.onTurnStarted('session-1', signal);
        expect(tracker.onOpeningFinished('session-1', signal, 'skipped')).toBe(signal);
    });

    it('enforces cooldown and attempt cap across mid-turn retries', () => {
        const tracker = new MidTurnNamingTracker(8);
        tracker.onTurnStarted('session-1', signal);
        expect(tracker.onOpeningFinished('session-1', signal, 'skipped')).toBeUndefined();

        expect(tracker.onReply('session-1', 'term-1', false, 10_000)).toBe(signal);
        tracker.onMidTurnFinished('session-1', signal, 'skipped', 10_000);

        expect(
            tracker.onReply('session-1', 'term-1', false, 10_000 + MID_TURN_NAMING_COOLDOWN_MS - 1),
        ).toBeUndefined();
        expect(
            tracker.onReply('session-1', 'term-1', false, 10_000 + MID_TURN_NAMING_COOLDOWN_MS),
        ).toBe(signal);
        tracker.onMidTurnFinished(
            'session-1',
            signal,
            'skipped',
            10_000 + MID_TURN_NAMING_COOLDOWN_MS,
        );

        expect(MAX_MID_TURN_NAMING_ATTEMPTS).toBe(2);
        expect(
            tracker.onReply('session-1', 'term-1', false, 10_000 + MID_TURN_NAMING_COOLDOWN_MS * 3),
        ).toBeUndefined();
    });
});

describe('SessionAutoNamingService mid-turn retries', () => {
    it('names a long-running Session on a mid-turn assistant reply after the opening request skipped', async () => {
        const f = await namingFixture();
        const read = vi
            .spyOn(agentFunctions, 'readAgentTitleContext')
            .mockResolvedValueOnce(OPENING_ONLY)
            .mockResolvedValue(WITH_REPLY);
        const generate = vi
            .spyOn(f.agents, 'generateTitle')
            .mockResolvedValueOnce('SKIP')
            .mockResolvedValueOnce('Fix webhook retry timeout');

        f.startTurn();
        await vi.waitFor(() => expect(namingReasons(f.log)).toEqual(['turnStarted:skipped']));
        expect(f.database.getSession(f.sessionId)?.title).toBe('Untitled');

        f.service.observeMidTurnReply(f.terminalId);
        await vi.waitFor(() =>
            expect(f.database.getSession(f.sessionId)?.title).toBe('Fix webhook retry timeout'),
        );
        expect(namingReasons(f.log)).toEqual(['turnStarted:skipped', 'midTurnReply:completed']);
        expect(read).toHaveBeenCalledTimes(2);
        expect(generate).toHaveBeenCalledTimes(2);

        // Once named mid-turn, completing the turn does not generate another title.
        f.finishTurn();
        expect(generate).toHaveBeenCalledTimes(2);
    });

    it('chains a mid-turn retry immediately when an assistant reply lands while turnStarted is in flight', async () => {
        const f = await namingFixture();
        const openingDeferred = Promise.withResolvers<string>();
        vi.spyOn(agentFunctions, 'readAgentTitleContext')
            .mockResolvedValueOnce(OPENING_ONLY)
            .mockResolvedValue(WITH_REPLY);
        const generate = vi
            .spyOn(f.agents, 'generateTitle')
            .mockImplementationOnce(() => openingDeferred.promise)
            .mockResolvedValueOnce('Investigate worker timeouts');

        f.startTurn();
        await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));

        // Reply arrives before the opening title sample finishes.
        f.service.observeMidTurnReply(f.terminalId);
        openingDeferred.resolve('SKIP');

        await vi.waitFor(() =>
            expect(f.database.getSession(f.sessionId)?.title).toBe('Investigate worker timeouts'),
        );
        expect(namingReasons(f.log)).toEqual(['turnStarted:skipped', 'midTurnReply:completed']);
    });

    it('bounds mid-turn attempts by cooldown and cap without delaying turnFinished', async () => {
        vi.useFakeTimers();
        const f = await namingFixture();
        vi.spyOn(agentFunctions, 'readAgentTitleContext')
            .mockResolvedValueOnce(OPENING_ONLY)
            .mockResolvedValue(WITH_REPLY);
        const generate = vi
            .spyOn(f.agents, 'generateTitle')
            .mockResolvedValueOnce('SKIP')
            .mockResolvedValueOnce('SKIP')
            .mockResolvedValueOnce('SKIP')
            .mockResolvedValueOnce('Webhook timeout fix');

        f.startTurn();
        await vi.waitFor(() => expect(namingReasons(f.log)).toEqual(['turnStarted:skipped']));

        // First mid-turn attempt runs immediately and skips.
        f.service.observeMidTurnReply(f.terminalId);
        await vi.waitFor(() =>
            expect(namingReasons(f.log)).toEqual(['turnStarted:skipped', 'midTurnReply:skipped']),
        );

        // Reply inside cooldown is ignored.
        f.service.observeMidTurnReply(f.terminalId);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(generate).toHaveBeenCalledTimes(2);

        // After 30s cooldown, second mid-turn attempt runs and skips (hits cap of 2).
        await vi.advanceTimersByTimeAsync(MID_TURN_NAMING_COOLDOWN_MS);
        f.service.observeMidTurnReply(f.terminalId);
        await vi.waitFor(() =>
            expect(namingReasons(f.log)).toEqual([
                'turnStarted:skipped',
                'midTurnReply:skipped',
                'midTurnReply:skipped',
            ]),
        );

        // Third reply after another cooldown is blocked by MAX_MID_TURN_NAMING_ATTEMPTS.
        await vi.advanceTimersByTimeAsync(MID_TURN_NAMING_COOLDOWN_MS * 2);
        f.service.observeMidTurnReply(f.terminalId);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(generate).toHaveBeenCalledTimes(3);

        // Completing the turn runs immediately without any post-turn cooldown from mid-turn retries.
        f.finishTurn();
        await vi.waitFor(() =>
            expect(f.database.getSession(f.sessionId)?.title).toBe('Webhook timeout fix'),
        );
        expect(namingReasons(f.log)).toEqual([
            'turnStarted:skipped',
            'midTurnReply:skipped',
            'midTurnReply:skipped',
            'turnFinished:completed',
        ]);
    });

    it('hands over cleanly when turnFinished arrives while a mid-turn attempt is pending transcript', async () => {
        vi.useFakeTimers();
        const f = await namingFixture();
        const midTurnRead = Promise.withResolvers<typeof OPENING_ONLY>();
        vi.spyOn(agentFunctions, 'readAgentTitleContext')
            .mockResolvedValueOnce(OPENING_ONLY)
            .mockImplementationOnce(() => midTurnRead.promise)
            .mockResolvedValue(WITH_REPLY);
        vi.spyOn(f.agents, 'generateTitle')
            .mockResolvedValueOnce('SKIP')
            .mockResolvedValueOnce('Final completed title');

        f.startTurn();
        await vi.waitFor(() => expect(namingReasons(f.log)).toEqual(['turnStarted:skipped']));

        f.service.observeMidTurnReply(f.terminalId);
        await vi.advanceTimersByTimeAsync(0);
        f.finishTurn();
        // Mid-turn read resolves without assistant text; handover suppresses settle retries and runs turnFinished.
        midTurnRead.resolve(OPENING_ONLY);

        await vi.waitFor(() =>
            expect(f.database.getSession(f.sessionId)?.title).toBe('Final completed title'),
        );
        expect(namingReasons(f.log)).toEqual([
            'turnStarted:skipped',
            'midTurnReply:insufficientContext',
            'turnFinished:completed',
        ]);
    });

    it('defers ambiguous attachment or Latin openings in zh-CN until the assistant reply confirms language', async () => {
        const f = await namingFixture(() => 'zh-CN');
        const attachmentOnly = {
            opening: [
                {
                    role: 'user' as const,
                    text: agentChatTextWithPathReferences(
                        '[Image #1]',
                        [{ path: '/Users/me/Desktop/monthly-report.html', isDirectory: false }],
                        'Antigravity',
                    ),
                },
            ],
            recent: [],
        };
        const withChineseReply = {
            opening: [
                ...attachmentOnly.opening,
                { role: 'assistant' as const, text: '我来核对这份月度对账明细。' },
            ],
            recent: [],
        };
        vi.spyOn(agentFunctions, 'readAgentTitleContext')
            .mockResolvedValueOnce(attachmentOnly)
            .mockResolvedValue(withChineseReply);
        const generate = vi.spyOn(f.agents, 'generateTitle').mockResolvedValue('月度对账核对');

        f.startTurn();
        await vi.waitFor(() => expect(namingReasons(f.log)).toEqual(['turnStarted:skipped']));
        // Deferred without spending a low-cost model call before the reply arrived.
        expect(generate).not.toHaveBeenCalled();

        f.service.observeMidTurnReply(f.terminalId);
        await vi.waitFor(() =>
            expect(f.database.getSession(f.sessionId)?.title).toBe('月度对账核对'),
        );
        expect(generate).toHaveBeenCalledOnce();
        expect(generate.mock.calls[0]?.[1].prompt).toContain(
            '<title_language>Chinese</title_language>',
        );
        expect(namingReasons(f.log)).toEqual(['turnStarted:skipped', 'midTurnReply:completed']);
    });
});
