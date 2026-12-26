import type { AgentChatCommand } from '@caxri/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AntigravityOpeningCommands, hasCompactCommand } from '../opening-commands';

const compact: AgentChatCommand = { name: 'compact', description: 'Compact conversation' };
const goal: AgentChatCommand = { name: 'goal', description: 'Run a goal', goal: true };

afterEach(() => {
    vi.useRealTimers();
});

describe('AntigravityOpeningCommands', () => {
    it('detects whether /compact is present in the advertised command list', () => {
        expect(hasCompactCommand([goal])).toBe(false);
        expect(hasCompactCommand([goal, compact])).toBe(true);
    });

    it('resolves immediately when commands were observed before wait', async () => {
        const opening = new AntigravityOpeningCommands();
        opening.observe([goal, compact]);
        await expect(opening.wait(1_000)).resolves.toEqual([goal, compact]);
    });

    it('resolves when commands arrive while wait is pending', async () => {
        vi.useFakeTimers();
        const opening = new AntigravityOpeningCommands();
        const pending = opening.wait(1_000);
        opening.observe([goal]);
        await expect(pending).resolves.toEqual([goal]);
    });

    it('returns undefined when the timeout elapses before any commands arrive', async () => {
        vi.useFakeTimers();
        const opening = new AntigravityOpeningCommands();
        const pending = opening.wait(250);
        await vi.advanceTimersByTimeAsync(250);
        await expect(pending).resolves.toBeUndefined();
    });

    it('cancels pending waiters on close without retaining stale results after reset', async () => {
        const opening = new AntigravityOpeningCommands();
        const pendingClose = opening.wait(1_000);
        opening.close();
        await expect(pendingClose).resolves.toBeUndefined();

        opening.observe([goal]);
        opening.reset();
        await expect(opening.wait(10)).resolves.toBeUndefined();
    });

    it('keeps the latest command list observed during the same open cycle', async () => {
        const opening = new AntigravityOpeningCommands();
        opening.observe([goal]);
        opening.observe([goal, compact]);
        await expect(opening.wait(1_000)).resolves.toEqual([goal, compact]);
    });
});
