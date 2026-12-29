import { sessionUsageTabPath, usageTabPath } from '@caxri/protocol';

import { getBootstrap } from '../../stores/selectors';
import { openEditorTab } from '../editor/document-commands';
import { openSession } from '../session/session-commands';
import { activateTerminal } from '../terminal/terminal-commands';

/**
 * Opens the global Usage overview tab.
 */
export function openUsagePage(): void {
    openEditorTab(usageTabPath());
}

/**
 * Opens the dedicated single-Session Usage analysis tab for `sessionId`.
 */
export function openSessionUsagePage(sessionId: string): void {
    openEditorTab(sessionUsageTabPath(sessionId));
}

/**
 * Switches to `sessionId`, or focuses its first Terminal tab when already viewing that Session (such as clicking "Open
 * Session" from the current Session's own Usage tab).
 */
export function openUsageSession(sessionId: string): void {
    const bootstrap = getBootstrap();
    if (bootstrap?.selectedSessionId !== sessionId) {
        openSession(sessionId);
        return;
    }
    const terminal = bootstrap.terminals.find((item) => item.sessionId === sessionId);
    if (terminal) activateTerminal(terminal.id);
}

/**
 * The status bar usage chip's click: opens the dedicated single-Session Usage page for the Session that owns
 * `terminalId`, or the global Usage tab when the Terminal is no longer known.
 */
export function openUsagePageForTerminal(terminalId: string): void {
    const sessionId = getBootstrap()?.terminals.find(
        (terminal) => terminal.id === terminalId,
    )?.sessionId;
    if (sessionId) openSessionUsagePage(sessionId);
    else openUsagePage();
}
