import { EventEmitter } from 'node:events';

import { logEventCatalog } from '@caxri/system';
import { afterEach, describe, expect, it, vi } from 'vitest';

const electronState = vi.hoisted(() => ({
    created: [] as FakeWindow[],
}));

// eslint-disable-next-line unicorn/prefer-event-target -- stands in for Electron's WebContents, an EventEmitter
class FakeWebContents extends EventEmitter {
    setWindowOpenHandler = vi.fn();
}

// eslint-disable-next-line unicorn/prefer-event-target -- stands in for Electron's BrowserWindow, an EventEmitter
class FakeWindow extends EventEmitter {
    destroy = vi.fn();
    isDestroyed = vi.fn(() => false);
    loadURL = vi.fn(() => Promise.resolve());
    show = vi.fn();
    webContents = new FakeWebContents();
}

vi.mock('electron', () => ({
    BrowserWindow: class {
        constructor() {
            const window = new FakeWindow();
            electronState.created.push(window);

            return window;
        }
    },
}));

vi.mock('../../renderer-hang-observer', () => ({
    observeRendererHangs: vi.fn(),
}));

import { createAuxiliaryWindow } from '../auxiliary-window';

describe('createAuxiliaryWindow quit guard', () => {
    afterEach(() => {
        electronState.created.length = 0;
        vi.useRealTimers();
    });

    it('suppresses crash logging and reload timers once quitting has started', () => {
        vi.useFakeTimers();
        const write = vi.fn();
        let isQuitting = false;
        const window = createAuxiliaryWindow({
            browserWindow: {},
            events: logEventCatalog.processExplorer,
            isQuitting: () => isQuitting,
            logger: { write },
            rendererUrl: 'app://process-explorer',
            showOnReady: false,
        });
        const fake = electronState.created[0];
        expect(fake).toBe(window);
        fake.loadURL.mockClear();

        isQuitting = true;
        fake.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
        vi.advanceTimersByTime(1_000);

        expect(write).not.toHaveBeenCalled();
        expect(fake.loadURL).not.toHaveBeenCalled();
        expect(fake.destroy).not.toHaveBeenCalled();
    });

    it('cancels a scheduled reload if quitting begins before the retry timer fires', () => {
        vi.useFakeTimers();
        const write = vi.fn();
        let isQuitting = false;
        createAuxiliaryWindow({
            browserWindow: {},
            events: logEventCatalog.processExplorer,
            isQuitting: () => isQuitting,
            logger: { write },
            rendererUrl: 'app://process-explorer',
            showOnReady: false,
        });
        const fake = electronState.created[0];
        fake.loadURL.mockClear();

        fake.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
        expect(write).toHaveBeenCalledOnce();

        isQuitting = true;
        vi.advanceTimersByTime(1_000);
        expect(fake.loadURL).not.toHaveBeenCalled();
    });
});
