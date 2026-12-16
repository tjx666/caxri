import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AntigravityUsageAnswer } from '../../agents/providers/antigravity/usage-command';
import type { CaxriDatabase } from '../../db';
import { AgentUsageGuards } from '../../usage';
import { ChatUsageContinuation } from '../continuation/chat-usage-continuation';
import { ChatUsageLimitWaits } from '../continuation/chat-usage-limit-waits';
import { fixture } from './chat-service-fixture';

/**
 * The `agy usage` reading every quota read answers with; unknown until a test sets it.
 */
const usageReading = vi.hoisted(() => ({
    answer: { status: 'unknown' } as AntigravityUsageAnswer,
}));

vi.mock('../../agents/providers/antigravity/usage-command', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readAntigravityUsage: () => Promise.resolve(usageReading.answer),
}));

afterEach(() => {
    usageReading.answer = { status: 'unknown' };
});

const RESETS_AT = Date.now() + 2 * 3_600_000;

function reading(gemini: number, claude = 20): AntigravityUsageAnswer {
    return {
        status: 'signedIn',
        limit: {
            observedAt: Date.now(),
            windows: [
                {
                    windowMinutes: 300,
                    usedPercent: gemini,
                    resetsAt: RESETS_AT,
                    scope: 'session',
                    group: 'Gemini',
                },
                {
                    windowMinutes: 300,
                    usedPercent: claude,
                    resetsAt: RESETS_AT,
                    scope: 'session',
                    group: 'Claude & GPT',
                },
            ],
        },
    };
}

/**
 * A fake Antigravity Chat with the usage guards, the continuation, and the waits composed as Server Core does.
 */
async function agyChat() {
    let guards: AgentUsageGuards | undefined;
    let usage: ChatUsageContinuation | undefined;
    const chat = await fixture({
        provider: 'antigravity',
        usage: (database: CaxriDatabase, logger) => {
            guards = new AgentUsageGuards({ database, logger });
            usage = new ChatUsageContinuation({
                database,
                logger,
                launchSettings: () => ({ args: [] }) as never,
                resolveExecutable: (kind) => Promise.resolve(`/fake/${kind}`),
                guards,
                createDelegation: vi.fn(),
                discardSession: vi.fn(),
            });
            return usage;
        },
        usageLimitWaits: (database, logger) =>
            new ChatUsageLimitWaits({
                database,
                logger,
                settings: () => ({ 'agentChat.autoContinueAtUsageLimit': true }),
                isUsageGuarded: (terminalId) => usage?.isBlocked(terminalId) ?? false,
            }),
    });
    return { ...chat, guards: guards! };
}

describe('Antigravity Chat continuing on another model (issue #4339)', () => {
    it('offers Claude Opus on a used-up Gemini turn and continues there', async () => {
        usageReading.answer = reading(100);
        const { service, terminal, until, usage } = await agyChat();
        await until((snapshot) => snapshot.status === 'ready');
        await service.send(terminal.id, { text: 'usage exhausted' });
        const offered = await until((snapshot) => {
            const notice = snapshot.items.at(-1);
            return notice?.type === 'notice' && notice.usageLimit?.switchModel !== undefined;
        });
        const turnId = offered.turns.at(-1)!.id;
        expect(offered.items.at(-1)).toMatchObject({
            usageLimit: {
                window: 'session',
                switchModel: { model: 'claude-fake-opus', displayName: 'Claude Fake Opus' },
            },
        });

        await usage!.continueWithModel(
            terminal.id,
            { model: 'claude-fake-opus', turnId },
            () => {},
        );
        const continued = await until(
            (snapshot) =>
                snapshot.model === 'claude-fake-opus' &&
                snapshot.turns.at(-1)?.id !== turnId &&
                snapshot.turns.at(-1)?.status === 'completed',
        );
        // The hidden prompt continues the work without a user message on the timeline.
        expect(continued.items.filter((item) => item.type === 'userMessage')).toHaveLength(1);
        expect(continued.items.at(-1)).toMatchObject({ type: 'agentMessage' });
        // The offer is gone from the notice once the Chat runs on the other group.
        const notice = continued.items.find((item) => item.id === `${turnId}:error`);
        expect(notice?.type === 'notice' && notice.usageLimit?.switchModel).toBeFalsy();
    });

    it('holds a Gemini Chat at the 5-hour guard, then compacts and continues on Opus', async () => {
        const { service, terminal, until, guards, logWrite, usage } = await agyChat();
        await until((snapshot) => snapshot.status === 'ready');
        const guarded = reading(97.5);
        if (guarded.status === 'signedIn') guards.observe('antigravity', guarded.limit);
        const held = await until((snapshot) => snapshot.usageGuard !== undefined);
        expect(held.usageGuard).toMatchObject({
            window: 'session',
            group: 'Gemini',
            switchModel: { model: 'claude-fake-opus' },
        });
        await expect(service.send(terminal.id, { text: 'hello' })).rejects.toMatchObject({
            code: 'USAGE_LIMITED',
        });

        await usage!.continueWithModel(
            terminal.id,
            { model: 'claude-fake-opus', compact: true },
            () => {},
        );
        const switched = await until(
            (snapshot) =>
                snapshot.model === 'claude-fake-opus' && snapshot.usageGuard === undefined,
        );
        expect(switched.turns.at(-1)?.status).toBe('completed');
        // The Opus group has room, so the Chat takes messages again.
        await service.send(terminal.id, { text: 'carry on' });
        await until((snapshot) => snapshot.turns.at(-1)?.status === 'completed');
        const switches = logWrite.mock.calls
            .map((call) => call[2]?.fields)
            .filter((fields) => fields?.compaction !== undefined);
        expect(switches).toEqual([
            expect.objectContaining({ outcome: 'switched', compaction: 'completed' }),
        ]);
    });

    it('refuses compact-and-switch while no 5-hour guard holds the Chat', async () => {
        const { terminal, until, usage } = await agyChat();
        await until((snapshot) => snapshot.status === 'ready');
        await expect(
            usage!.continueWithModel(
                terminal.id,
                { model: 'claude-fake-opus', compact: true },
                () => {},
            ),
        ).rejects.toMatchObject({ code: 'CONFLICT' });
    });
});
