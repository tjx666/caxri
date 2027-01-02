import { beforeEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => ({
    dialog: { showMessageBox: vi.fn() },
    shell: { openExternal: vi.fn() },
}));
vi.mock('electron', () => ({ dialog: electronMock.dialog, shell: electronMock.shell }));

import type { DesktopServerConnection } from '../connection/server-connection';
import { createMainMethodHandler } from '../main-methods';
import type { ProcessExplorerWindowController } from '../process-explorer/window';
import type { UpdateService } from '../updates/updates';
import type { createWorkbenchRootAuthority } from '../workbench-root-authority';

const window = { isDestroyed: () => false };

beforeEach(() => {
    electronMock.dialog.showMessageBox.mockReset();
    electronMock.shell.openExternal.mockReset();
});

describe('external.open trusted domains cache wiring', () => {
    it('reuses cached trusted domains across clicks until settings.changed invalidates them', async () => {
        let domains = ['https://example.com'];
        let listener: ((event: unknown) => void) | undefined;
        const request = vi.fn((method: string, parameters?: unknown) => {
            if (method === 'settings.get')
                return Promise.resolve({
                    value: { 'security.trustedDomains': domains },
                    source: 'default',
                });
            if (method === 'settings.trustDomain') {
                const { domain } = parameters as { domain: string };
                domains = [...domains, domain];
                return Promise.resolve({
                    value: { 'security.trustedDomains': domains },
                    source: 'default',
                });
            }
            return Promise.reject(new Error(`Unexpected method: ${method}`));
        });
        const onEvent = vi.fn((callback: (event: unknown) => void) => {
            listener = callback;
            return () => {};
        });
        const supervisor = { onEvent, request } as unknown as DesktopServerConnection;
        const handle = createMainMethodHandler({
            getCaxriBot: vi.fn(),
            revealSessionInWorkbench: () => Promise.resolve(),
            openSettingsInWorkbench: () => Promise.resolve(),
            getProcessExplorer: () => ({}) as ProcessExplorerWindowController,
            getRemoteDebugging: () => ({ port: '9223', transport: 'port' }) as const,
            getUserDataPath: () => '/user-data',
            getSupervisor: () => supervisor,
            getUpdateService: () => ({}) as UpdateService,
            getWindow: () => window as never,
            workbenchRootAuthority: {} as ReturnType<typeof createWorkbenchRootAuthority>,
        });

        await handle({ method: 'external.open', params: { url: 'https://example.com/1' } });
        await handle({ method: 'external.open', params: { url: 'https://example.com/2' } });
        expect(request).toHaveBeenCalledTimes(1);
        expect(onEvent).toHaveBeenCalledTimes(1);
        expect(listener).toBeTypeOf('function');

        // Trusting a new domain updates the cache directly without another settings.get round-trip.
        electronMock.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
        await handle({ method: 'external.open', params: { url: 'https://other.example/1' } });
        await handle({ method: 'external.open', params: { url: 'https://other.example/2' } });
        expect(request.mock.calls.filter(([method]) => method === 'settings.get')).toHaveLength(1);

        // Removing the domain via settings.changed forces a fresh settings.get on the next open.
        domains = [];
        listener!({ event: 'settings.changed', payload: { source: '{}' } });
        electronMock.dialog.showMessageBox.mockResolvedValueOnce({ response: 2 });
        await expect(
            handle({ method: 'external.open', params: { url: 'https://example.com/3' } }),
        ).resolves.toEqual({ status: 'canceled' });
        expect(request.mock.calls.filter(([method]) => method === 'settings.get')).toHaveLength(2);
    });
});
