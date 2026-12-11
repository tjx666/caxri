import { describe, expect, it, vi } from 'vitest';

import {
    installActivationHandlers,
    WORKBENCH_ROOT_SWEEP_COOLDOWN_MS,
} from '../activation-handlers';

function setup(validate: () => Promise<unknown> = () => Promise.resolve(null)) {
    const listeners = new Map<string, () => void>();
    const clock = { now: 1_000 };
    const validateWorkbenchRoots = vi.fn(validate);
    const openMainWindow = vi.fn();
    installActivationHandlers({
        app: {
            on: ((event: string, listener: () => void) => {
                listeners.set(event, listener);
            }) as never,
        },
        now: () => clock.now,
        openMainWindow,
        validateWorkbenchRoots,
    });
    const emit = (event: string) => {
        const listener = listeners.get(event);
        expect(listener).toBeDefined();
        listener!();
    };
    return { clock, emit, openMainWindow, validateWorkbenchRoots };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('installActivationHandlers', () => {
    it('sweeps on the first focus, then skips focus events inside the cooldown', async () => {
        const { clock, emit, validateWorkbenchRoots } = setup();
        emit('browser-window-focus');
        await settle();
        clock.now += WORKBENCH_ROOT_SWEEP_COOLDOWN_MS - 1;
        emit('browser-window-focus');
        emit('activate');
        expect(validateWorkbenchRoots).toHaveBeenCalledTimes(1);
        clock.now += 1;
        emit('browser-window-focus');
        expect(validateWorkbenchRoots).toHaveBeenCalledTimes(2);
    });

    it('still reopens the main window on activate while the sweep is throttled', async () => {
        const { emit, openMainWindow, validateWorkbenchRoots } = setup();
        emit('activate');
        await settle();
        emit('activate');
        expect(openMainWindow).toHaveBeenCalledTimes(2);
        expect(validateWorkbenchRoots).toHaveBeenCalledTimes(1);
    });

    it('coalesces focus events while a sweep is still running', async () => {
        let finish: () => void = () => {};
        const { clock, emit, validateWorkbenchRoots } = setup(
            () =>
                new Promise((resolve) => {
                    finish = () => resolve(null);
                }),
        );
        emit('browser-window-focus');
        clock.now += WORKBENCH_ROOT_SWEEP_COOLDOWN_MS * 3;
        emit('browser-window-focus');
        expect(validateWorkbenchRoots).toHaveBeenCalledTimes(1);
        finish();
        await settle();
        emit('browser-window-focus');
        expect(validateWorkbenchRoots).toHaveBeenCalledTimes(2);
    });

    it('retries on the next focus after a failed sweep', async () => {
        const { emit, validateWorkbenchRoots } = setup(() => Promise.reject(new Error('down')));
        emit('browser-window-focus');
        await settle();
        emit('browser-window-focus');
        expect(validateWorkbenchRoots).toHaveBeenCalledTimes(2);
    });
});
