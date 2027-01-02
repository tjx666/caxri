import { openExternalUrl } from '../../lib/external-link';
import { pushToast } from '../../stores/toasts';
import { revealChatWorkspace, showNavigationView } from '../navigation-rail/navigation-commands';
import { didSelectSession } from '../session/session-commands';
import { revealBotInbox } from './bot-inbox-store';
import { stopBotFromWorkbench } from './bot-stop-commands';

/**
 * Switches to the Chat workspace and selects the Session a board row or Inbox card points to.
 */
export function revealBotSession(sessionId: string): void {
    revealChatWorkspace();
    // Fire-and-forget: didSelectSession reports any selection failure through a toast.
    void didSelectSession(sessionId);
}

/**
 * Switches the Navigation Rail to Caxri Bot, opens its Inbox column, and focuses the first open item.
 */
export function openBotInbox(): void {
    showNavigationView('bot');
    revealBotInbox();
}

/**
 * Stops Caxri Bot, confirming first if it is in the middle of a turn, and leaves the Bot Rail view.
 */
export function stopBot(): void {
    // Fire-and-forget: stopBotFromWorkbench reports failures through toasts.
    void stopBotFromWorkbench();
}

export function openBotPullRequest(url: string): void {
    // Fire-and-forget: openExternalUrl reports its own rejection through the callback.
    void openExternalUrl(url, (message) => pushToast('error', message));
}
