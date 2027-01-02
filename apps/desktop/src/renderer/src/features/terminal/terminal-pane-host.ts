import type { AgentProvider } from '@caxri/protocol';

import { useDialogStore } from '../../stores/dialogs';
import { isBotTerminalId } from '../caxri-bot/bot-client';

/**
 * What a Terminal pane asks of its host surface. Ordinary Workbench Terminals resolve links through their Session's
 * Project and Git views; Caxri Bot's own Terminal lives in its hidden workspace, so its file links go through
 * `caxriBot.openFileLink` instead of `terminal.openFileLink` and commit links are omitted.
 */
export interface TerminalPaneHost {
    /**
     * Opens Settings, where the user points Caxri at a missing Agent CLI. `provider` scrolls straight to that Agent's
     * Executable row instead of Settings' default view, when the pane knows which Agent is missing.
     */
    openSettings(provider?: AgentProvider): void;
    /**
     * Whether links may resolve through the Workbench: file links open its editor, commit links its Git view, and a
     * reference's hover card loads its details from the Session's Git. Without it only URLs and files are links (file
     * links hand off to the Workbench through `caxriBot.openFileLink`), and a reference keeps its basic card.
     */
    hasWorkbenchLinks: boolean;
}

const openSettings: TerminalPaneHost['openSettings'] = (provider) =>
    useDialogStore.getState().openSettings(provider ? 'agent-executable' : 'ui', provider);

const WORKBENCH_HOST: TerminalPaneHost = {
    openSettings,
    hasWorkbenchLinks: true,
};

const BOT_HOST: TerminalPaneHost = {
    openSettings,
    hasWorkbenchLinks: false,
};

export function terminalPaneHost(terminalId?: string): TerminalPaneHost {
    return isBotTerminalId(terminalId) ? BOT_HOST : WORKBENCH_HOST;
}
