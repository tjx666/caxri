import { describe, expect, it, vi } from 'vitest';

import { isTurnEnded, isTurnNotSteerable } from '../../../chat-provider';
import type { AcpActiveTurn } from '../dialect';
import { routeAcpMessage } from '../steer';

const turn: AcpActiveTurn = {
    id: 'turn-1',
    startedAt: 0,
    isCompaction: false,
    prompt: 0,
    onFinished: [],
};

const steerable = { label: 'Agent', exactTurnSteer: true };

async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    return undefined;
}

describe('routeAcpMessage', () => {
    it('steers the exact running turn when the agent confirms delivery into it', async () => {
        const steer = vi.fn(() => Promise.resolve('steered' as const));
        await expect(
            routeAcpMessage({ dialect: steerable, turn, exactTurnId: 'turn-1', steer }),
        ).resolves.toBe('steered');
        expect(steer).toHaveBeenCalledWith(turn);
    });

    it('refuses an exact-turn steer as not steerable for an agent without exact delivery', async () => {
        const steer = vi.fn(() => Promise.resolve('steered' as const));
        const error = await rejection(
            routeAcpMessage({ dialect: { label: 'Agent' }, turn, exactTurnId: 'turn-1', steer }),
        );
        expect(isTurnNotSteerable(error)).toBe(true);
        expect(steer).not.toHaveBeenCalled();
    });

    it('refuses an exact-turn steer as ended, never starting a turn, when that turn is gone', async () => {
        const steer = vi.fn(() => Promise.resolve('turnEnded' as const));
        const gone = await Promise.all(
            [undefined, { ...turn, id: 'turn-2' }].map((current) =>
                rejection(
                    routeAcpMessage({
                        dialect: steerable,
                        turn: current,
                        exactTurnId: 'turn-1',
                        steer,
                    }),
                ),
            ),
        );
        expect(gone.map(isTurnEnded)).toEqual([true, true]);
        expect(steer).not.toHaveBeenCalled();
        const ended = await rejection(
            routeAcpMessage({ dialect: steerable, turn, exactTurnId: 'turn-1', steer }),
        );
        expect(isTurnEnded(ended)).toBe(true);
    });

    it('starts a turn for a plain message when none runs or the running one ended meanwhile', async () => {
        const steer = vi.fn(() => Promise.resolve('turnEnded' as const));
        await expect(
            routeAcpMessage({ dialect: steerable, turn: undefined, exactTurnId: undefined, steer }),
        ).resolves.toBe('startTurn');
        await expect(
            routeAcpMessage({ dialect: steerable, turn, exactTurnId: undefined, steer }),
        ).resolves.toBe('startTurn');
    });

    it('refuses a plain mid-turn message for an agent that cannot steer, so the service queues it', async () => {
        const error = await rejection(
            routeAcpMessage({
                dialect: { label: 'Agent' },
                turn,
                exactTurnId: undefined,
                steer: undefined,
            }),
        );
        expect(isTurnNotSteerable(error)).toBe(true);
    });
});
