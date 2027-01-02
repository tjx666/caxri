import { beforeEach, describe, expect, it } from 'vitest';

import { useDialogStore } from '../../../stores/dialogs';
import { useNavigationViewStore } from '../../../stores/navigation/navigation-view';
import { terminalPaneHost } from '../../terminal/terminal-pane-host';
import { useCaxriBotStore } from '../bot-client';
import { openBotInbox } from '../bot-commands';
import { useBotInboxUiStore } from '../bot-inbox-store';

beforeEach(() => {
    useCaxriBotStore.setState({
        identity: { projectId: 'bot-p', sessionId: 'bot-s', terminalId: 'bot-t' },
    });
    useNavigationViewStore.setState({ activeView: 'chat', previousView: 'chat' });
    useBotInboxUiStore.setState({ isVisible: false, isFocusRequested: false });
});

describe('Caxri Bot Terminal host', () => {
    it('opens in-window Settings for a missing Agent executable', () => {
        const before = useDialogStore.getState().settingsRequest.id;

        terminalPaneHost('bot-t').openSettings('codex');

        expect(useDialogStore.getState().settingsRequest).toEqual({
            id: before + 1,
            provider: 'codex',
            view: 'agent-executable',
        });
    });

    it('disables Workbench-only links for Caxri Bot Terminal while keeping them for Workbench Terminals', () => {
        expect(terminalPaneHost('bot-t').hasWorkbenchLinks).toBe(false);
        expect(terminalPaneHost('workbench-t').hasWorkbenchLinks).toBe(true);
    });
});

describe('openBotInbox', () => {
    it('switches the Navigation Rail to Bot and reveals its Inbox with focus requested', () => {
        openBotInbox();

        expect(useNavigationViewStore.getState().activeView).toBe('bot');
        expect(useBotInboxUiStore.getState().isVisible).toBe(true);
        expect(useBotInboxUiStore.getState().isFocusRequested).toBe(true);
    });
});
