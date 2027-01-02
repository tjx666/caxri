import type { BootstrapState } from '@caxri/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ request: vi.fn(() => Promise.resolve(null)) }));
vi.mock('../../lib/caxri', () => ({ caxri: { request: mocks.request } }));

import { useChromeLayoutStore } from '../../stores/chrome-layout';
import { openSettings, useDialogStore } from '../../stores/dialogs';
import { useEnvironmentStore } from '../../stores/environment';
import {
    resetNavigationFocusMemoryForTests,
    useNavigationViewStore,
} from '../../stores/navigation/navigation-view';
import { useWorkbenchStore } from '../../stores/workbench';
import { useBotBoardUiStore } from '../caxri-bot/bot-board-store';
import { useBotInboxUiStore } from '../caxri-bot/bot-inbox-store';
import { canCloseSettingsPage } from '../settings/settings-page-commands';
import {
    activateAccountsRailItem,
    activateBotRailItem,
    activateChatRailItem,
    didHandleTabCloseForNonChatView,
    revealChatWorkspace,
    showNavigationView,
    toggleActiveViewActivityMode,
    toggleActiveViewSidebar,
    toggleSettingsNavigationView,
    toggleZenModeForNavigation,
} from './navigation-commands';

describe('navigation commands', () => {
    beforeEach(() => {
        mocks.request.mockClear();
        resetNavigationFocusMemoryForTests();
        useNavigationViewStore.setState({ activeView: 'chat', previousView: 'chat' });
        useWorkbenchStore.setState({ bootstrap: undefined });
        useEnvironmentStore.setState({ hosts: [], state: { kind: 'local' } });
        useDialogStore.setState({
            settingsPageOpen: false,
            settingsRequest: { id: 0, view: 'ui' },
        });
        useChromeLayoutStore.setState({
            primarySidebarVisible: true,
            primarySidebarActivityMode: false,
            zenMode: false,
        });
        useBotBoardUiStore.setState({ isVisible: true });
        useBotInboxUiStore.setState({ isVisible: false });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('synchronizes settingsPageOpen and activeView through showNavigationView and toggleSettingsNavigationView', () => {
        showNavigationView('settings');
        expect(useNavigationViewStore.getState().activeView).toBe('settings');
        expect(useDialogStore.getState().settingsPageOpen).toBe(true);

        toggleSettingsNavigationView();
        expect(useNavigationViewStore.getState().activeView).toBe('chat');
        expect(useDialogStore.getState().settingsPageOpen).toBe(false);

        toggleSettingsNavigationView();
        expect(useNavigationViewStore.getState().activeView).toBe('settings');
        expect(useDialogStore.getState().settingsPageOpen).toBe(true);

        showNavigationView('chat');
        expect(useNavigationViewStore.getState().activeView).toBe('chat');
        expect(useDialogStore.getState().settingsPageOpen).toBe(false);
    });

    it('toggles Primary Side Bar when clicking Chat while already on Chat, and switches to Chat otherwise', () => {
        activateChatRailItem();
        expect(useChromeLayoutStore.getState().primarySidebarVisible).toBe(false);

        openSettings();
        activateChatRailItem();
        expect(useNavigationViewStore.getState().activeView).toBe('chat');
        expect(useDialogStore.getState().settingsPageOpen).toBe(false);
        expect(useChromeLayoutStore.getState().primarySidebarVisible).toBe(false);
    });

    it('gates Cmd+[ sidebar toggle and Cmd+Alt+U Activity toggle to the Chat view', () => {
        openSettings();
        toggleActiveViewSidebar();
        toggleActiveViewActivityMode();
        expect(useChromeLayoutStore.getState().primarySidebarVisible).toBe(true);
        expect(useChromeLayoutStore.getState().primarySidebarActivityMode).toBe(false);

        revealChatWorkspace();
        toggleActiveViewSidebar();
        toggleActiveViewActivityMode();
        expect(useChromeLayoutStore.getState().primarySidebarVisible).toBe(false);
        expect(useChromeLayoutStore.getState().primarySidebarActivityMode).toBe(true);
    });

    it('allows Escape to close Settings while keyboard focus sits on the Navigation Rail', () => {
        openSettings();
        const railButton = {
            tagName: 'BUTTON',
            isContentEditable: false,
            closest: (selector: string) =>
                selector.includes('[data-navigation-rail]') ? railButton : null,
        };
        vi.stubGlobal('document', { activeElement: railButton, body: {} });

        expect(canCloseSettingsPage()).toBe(true);
    });

    it('returns to Chat before entering Zen Mode from Settings', () => {
        openSettings();

        toggleZenModeForNavigation();

        expect(useNavigationViewStore.getState().activeView).toBe('chat');
        expect(useDialogStore.getState().settingsPageOpen).toBe(false);
        expect(useChromeLayoutStore.getState().zenMode).toBe(true);
    });

    it('intercepts Cmd+W while Settings or Bot is open and lets it pass through on Chat', () => {
        expect(didHandleTabCloseForNonChatView()).toBe(false);

        showNavigationView('bot');
        openSettings();
        expect(didHandleTabCloseForNonChatView()).toBe(true);
        expect(useNavigationViewStore.getState().activeView).toBe('bot');
        expect(useDialogStore.getState().settingsPageOpen).toBe(false);

        expect(didHandleTabCloseForNonChatView()).toBe(true);
        expect(useNavigationViewStore.getState().activeView).toBe('chat');
    });

    it('switches to Bot, reveals its Inbox when items wait, and toggles the Bot board on repeat click or Cmd+[', () => {
        activateBotRailItem(true);
        expect(useNavigationViewStore.getState().activeView).toBe('bot');
        expect(useBotInboxUiStore.getState().isVisible).toBe(true);
        expect(useBotBoardUiStore.getState().isVisible).toBe(true);

        activateBotRailItem(false);
        expect(useBotBoardUiStore.getState().isVisible).toBe(false);

        toggleActiveViewSidebar();
        expect(useBotBoardUiStore.getState().isVisible).toBe(true);
        expect(useChromeLayoutStore.getState().primarySidebarVisible).toBe(true);
    });

    it('forwards tear-off Bot opens to Main while allowing Bot in the primary window even on an SSH Host Session', () => {
        useWorkbenchStore.setState({
            bootstrap: { windowKey: 'win-2' } as unknown as BootstrapState,
        });
        showNavigationView('bot');
        expect(useNavigationViewStore.getState().activeView).toBe('chat');
        expect(mocks.request).toHaveBeenCalledExactlyOnceWith('caxriBot.open');

        mocks.request.mockClear();
        useWorkbenchStore.setState({
            bootstrap: { windowKey: 'main' } as unknown as BootstrapState,
        });
        useEnvironmentStore.setState({
            state: {
                kind: 'ssh',
                destination: 'devbox',
                hostIdentity: 'devbox',
                phase: 'connected',
                needsUserAction: false,
            },
        });
        showNavigationView('bot');
        expect(useNavigationViewStore.getState().activeView).toBe('bot');
        expect(mocks.request).not.toHaveBeenCalled();
    });

    it('switches to Accounts & Usage, keeps repeat Rail clicks and Cmd+[ as no-ops, and falls back in tear-off windows', () => {
        activateAccountsRailItem();
        expect(useNavigationViewStore.getState().activeView).toBe('accounts');

        activateAccountsRailItem();
        toggleActiveViewSidebar();
        expect(useNavigationViewStore.getState().activeView).toBe('accounts');
        expect(useChromeLayoutStore.getState().primarySidebarVisible).toBe(true);

        expect(didHandleTabCloseForNonChatView()).toBe(true);
        expect(useNavigationViewStore.getState().activeView).toBe('chat');

        useWorkbenchStore.setState({
            bootstrap: {
                selectedSessionId: 'session-1',
                sessions: [{ id: 'session-1', projectId: 'project-1' }],
                windowKey: 'win-2',
            } as unknown as BootstrapState,
        });
        showNavigationView('accounts');
        expect(useNavigationViewStore.getState().activeView).toBe('chat');
    });
});
