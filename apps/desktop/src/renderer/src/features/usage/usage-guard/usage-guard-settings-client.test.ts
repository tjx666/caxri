import { parse } from 'jsonc-parser';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getSettings: vi.fn<() => Promise<{ source: string }>>(),
    updateSettings: vi.fn<(payload: { source: string }) => Promise<void>>(),
    tryCommand: vi.fn<(label: string, action: () => Promise<void>) => Promise<void>>(),
}));

vi.mock('../../../i18n', () => ({
    translate: (key: string) => key,
}));

vi.mock('../../../stores/toasts', () => ({
    tryCommand: mocks.tryCommand,
}));

vi.mock('../../settings/settings-client', () => ({
    getSettings: mocks.getSettings,
    updateSettings: mocks.updateSettings,
}));

import {
    resetProviderUsageGuard,
    saveProviderUsageGuardField,
} from './usage-guard-settings-client';

describe('usage-guard-settings-client', () => {
    let currentSource = '{}';

    beforeEach(() => {
        currentSource = '{}';
        mocks.getSettings.mockReset();
        mocks.updateSettings.mockReset();
        mocks.tryCommand.mockReset();
        mocks.tryCommand.mockImplementation(async (_label, action) => {
            try {
                await action();
            } catch {
                // Match production toast wrapper: swallow after reporting so the queue keeps moving.
            }
        });
        mocks.getSettings.mockImplementation(() => Promise.resolve({ source: currentSource }));
        mocks.updateSettings.mockImplementation(({ source }) => {
            currentSource = source;
            return Promise.resolve();
        });
    });

    it('serializes concurrent field saves so later writes do not lose earlier edits', async () => {
        const firstWrite = Promise.withResolvers<void>();
        const events: string[] = [];

        mocks.getSettings.mockImplementation(() => {
            events.push('get');
            return Promise.resolve({ source: currentSource });
        });
        mocks.updateSettings.mockImplementationOnce(async ({ source }) => {
            events.push('update-1-start');
            await firstWrite.promise;
            currentSource = source;
            events.push('update-1-end');
        });
        mocks.updateSettings.mockImplementationOnce(({ source }) => {
            events.push('update-2');
            currentSource = source;
            return Promise.resolve();
        });

        saveProviderUsageGuardField('claude', 'fiveHourMaxPercent', 80);
        saveProviderUsageGuardField('claude', 'weeklyMaxPercent', 90);

        await vi.waitFor(() => {
            expect(events).toEqual(['get', 'update-1-start']);
        });

        firstWrite.resolve();

        await vi.waitFor(() => {
            expect(events).toEqual(['get', 'update-1-start', 'update-1-end', 'get', 'update-2']);
        });

        expect(parse(currentSource)).toEqual({
            'agents.providers': {
                claude: {
                    usageGuard: {
                        fiveHourMaxPercent: 80,
                        weeklyMaxPercent: 90,
                    },
                },
            },
        });
    });

    it('continues executing queued resets after an earlier write fails', async () => {
        currentSource = JSON.stringify({
            'agents.providers': {
                claude: {
                    usageGuard: {
                        fiveHourMaxPercent: 75,
                        weeklyMaxPercent: 85,
                    },
                },
            },
        });
        mocks.updateSettings.mockRejectedValueOnce(new Error('disk full'));

        saveProviderUsageGuardField('claude', 'fiveHourMaxPercent', 50);
        resetProviderUsageGuard('claude');

        await vi.waitFor(() => {
            expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
        });

        expect(parse(currentSource)).toEqual({
            'agents.providers': {
                claude: {
                    usageGuard: {
                        fiveHourMaxPercent: null,
                        weeklyMaxPercent: 99,
                    },
                },
            },
        });
    });
});
