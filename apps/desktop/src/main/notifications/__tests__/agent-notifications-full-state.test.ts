import type { BootstrapState } from '@caxri/protocol';
import { defaultAppSettings } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import {
    bootstrap,
    recordsChanged,
    session,
    terminal,
} from '../../__tests__/support/agent-notification-harness';
import { createAgentNotificationCoordinator } from '../agent-notifications';

describe('Agent notification full state.changed classification', () => {
    it('closes visible notifications on session.select without reloading bootstrap, and ignores ordering or root changes', async () => {
        const waiting = session({
            id: 'session-1',
            attentionGeneration: 1,
            hasUnread: true,
            lastAttentionKind: 'waiting',
        });
        let current = session({ id: 'session-1' });
        let isVisible = false;
        const close = vi.fn();
        const loadBootstrap = vi.fn<() => Promise<BootstrapState>>(() =>
            Promise.resolve(bootstrap(current)),
        );
        const coordinator = createAgentNotificationCoordinator({
            activateSession: () => Promise.resolve(),
            isSessionVisible: () => isVisible,
            loadBootstrap,
            loadRecords: () => Promise.resolve({ sessions: [current], terminals: [terminal()] }),
            loadSettings: () => Promise.resolve(defaultAppSettings),
            showNotification: () => ({ close }),
        });

        await coordinator.initialize();
        expect(loadBootstrap).toHaveBeenCalledTimes(1);

        current = waiting;
        coordinator.observe(recordsChanged);
        await coordinator.flush();
        expect(close).not.toHaveBeenCalled();

        isVisible = true;
        coordinator.observe({
            event: 'state.changed',
            payload: { kind: 'full', reason: 'session.select' },
        });
        coordinator.observe({
            event: 'state.changed',
            payload: { kind: 'full', reason: 'session.workbenchRoot' },
        });
        coordinator.observe({
            event: 'state.changed',
            payload: { kind: 'full', reason: 'session.reorder' },
        });
        await coordinator.flush();
        expect(close).toHaveBeenCalledTimes(1);
        expect(loadBootstrap).toHaveBeenCalledTimes(1);

        coordinator.observe({
            event: 'state.changed',
            payload: { kind: 'full', reason: 'session.archive' },
        });
        await coordinator.flush();
        expect(loadBootstrap).toHaveBeenCalledTimes(2);
    });
});
