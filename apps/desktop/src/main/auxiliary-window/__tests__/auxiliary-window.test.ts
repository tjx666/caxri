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

    it('invokes onCrashLoop right before destroying the window on a crash loop, and still destroys if it throws', () => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        const write = vi.fn();
        const events: string[] = [];
        const onCrashLoop = vi.fn(() => {
            events.push('onCrashLoop');
            throw new Error('notice failed');
        });
        createAuxiliaryWindow({
            browserWindow: {},
            events: logEventCatalog.processExplorer,
            logger: { write },
            onCrashLoop,
            rendererUrl: 'app://process-explorer',
            showOnReady: false,
        });
        const fake = electronState.created[0];
        fake.destroy.mockImplementation(() => {
            events.push('destroy');
        });

        // First three crashes reload without invoking onCrashLoop.
        for (let attempt = 0; attempt < 3; attempt += 1) {
            fake.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
        }
        expect(onCrashLoop).not.toHaveBeenCalled();
        expect(fake.destroy).not.toHaveBeenCalled();

        // Fourth crash inside the window triggers the crash loop, calls onCrashLoop, and still destroys the window.
        expect(() => {
            fake.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
        }).toThrow('notice failed');
        expect(onCrashLoop).toHaveBeenCalledOnce();
        expect(fake.destroy).toHaveBeenCalledOnce();
        expect(events).toEqual(['onCrashLoop', 'destroy']);
    });
});
