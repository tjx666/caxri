import { agentProviderCatalog } from '@caxri/protocol';

import { translate } from '../../i18n';
import { isPrimarySidebarShown, useChromeLayoutStore } from '../../stores/chrome-layout';
import { requestSessionRename } from '../../stores/dialogs';
import { getBootstrap, getSelectedSession } from '../../stores/selectors';
import { pushToast } from '../../stores/toasts';
import { canSuggestSessionTitle } from '../primary-sidebar/session-rename-draft';
import { sessionAgentTerminal } from './session-agent-terminal';

/**
 * Puts the selected Session's sidebar row into rename mode. The rename editor _is_ that row, so a hidden Primary Side
 * Bar is revealed first rather than letting the command type into a surface nobody can see; the same reveal
 * `beginSessionCreation` performs before opening its anchored menu.
 */
export function renameSelectedSession(): void {
    const session = getSelectedSession();
    if (session) renameSession(session.id);
}

/**
 * Puts one Session's sidebar row into rename mode, revealing a hidden Primary Side Bar first as
 * {@link renameSelectedSession} does. The Chat composer's `/rename` names its own Session rather than the selected one.
 */
export function renameSession(sessionId: string): void {
    if (!isPrimarySidebarShown(useChromeLayoutStore.getState()))
        useChromeLayoutStore.getState().setPrimarySidebarVisible(true);
    requestSessionRename(sessionId);
}

/**
 * `session.renameWithAi`: the selected Session's Rename with AI, the row's `Shift+Enter`, reached from the palette. It
 * opens the same inline editor and fills it with the suggestion, so nothing is saved until the user accepts it.
 */
export function renameSelectedSessionWithAi(): void {
    const session = getSelectedSession();
    if (!session) return;
    const terminal = sessionAgentTerminal(session, getBootstrap()?.terminals ?? []);
    if (!canSuggestSessionTitle(session, terminal)) {
        pushToast(
            'info',
            session.primaryAgentTerminalId !== undefined && terminal?.provider
                ? translate('session.rename.agentNamesItself', {
                      agent: agentProviderCatalog[terminal.provider].displayName,
                  })
                : translate('session.rename.noConversation'),
        );
        return;
    }
    if (!isPrimarySidebarShown(useChromeLayoutStore.getState()))
        useChromeLayoutStore.getState().setPrimarySidebarVisible(true);
    requestSessionRename(session.id, { suggest: true });
}
