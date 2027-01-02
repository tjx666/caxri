import { translate } from '../../i18n';
import { caxri } from '../../lib/caxri';
import { writeClipboardText } from '../../lib/clipboard';
import { caxriQueryKey, isQueryMethod, queryClient } from '../../queries/client';
import { describeFailureKey, isCancelledRequest, pushToast, tryCommand } from '../../stores/toasts';
import { revealChatWorkspace } from '../navigation-rail/navigation-commands';
import { openAgentSignInTerminal } from '../terminal/agent-sign-in';
import type { AccountsViewTab } from './view-store';

/**
 * Refreshes the active Accounts & Usage sub-view without clearing existing data on screen. In `accounts`, bypasses the
 * Server's cached CLI sign-in and Claude window answers in parallel and populates the shared TanStack Query cache keys
 * that `AccountsOverview` and `ClaudeWindowsForm` subscribe to.
 */
export async function refreshAccountsView(tab: AccountsViewTab): Promise<void> {
    if (tab === 'usage') {
        await queryClient.invalidateQueries({
            predicate: (query) => isQueryMethod(query.queryKey, 'usage.report'),
        });
        return;
    }
    const [availability, claudeWindows] = await Promise.allSettled([
        caxri.request('agentAvailability.get', { refresh: true }),
        caxri.request('claudeWindow.status', { refresh: true }),
    ]);
    let firstFailure: unknown;
    if (availability.status === 'fulfilled') {
        queryClient.setQueryData(caxriQueryKey('agentAvailability.get', {}), availability.value);
    } else if (!isCancelledRequest(availability.reason)) {
        firstFailure = availability.reason;
    }
    if (claudeWindows.status === 'fulfilled') {
        queryClient.setQueryData(
            caxriQueryKey('claudeWindow.status', { refresh: false }),
            claudeWindows.value,
        );
    } else if (!firstFailure && !isCancelledRequest(claudeWindows.reason)) {
        firstFailure = claudeWindows.reason;
    }
    await queryClient.invalidateQueries({
        predicate: (query) => isQueryMethod(query.queryKey, 'usage.limits'),
    });
    if (firstFailure) {
        pushToast('error', describeFailureKey(firstFailure, 'accounts.refreshFailed', translate));
    }
}

/**
 * Starts CLI sign-in from the Accounts overview: when a Session is already selected, switches to Chat and opens a Shell
 * Terminal with the sign-in command typed in; when no Session exists yet, copies the command directly to the clipboard
 * so a first-time user is never forced to add a Project just to run `claude auth login` or `codex login`.
 */
export async function signInProviderFromAccounts(
    command: string,
    selectedSessionId: string | undefined,
): Promise<void> {
    if (selectedSessionId) {
        revealChatWorkspace();
        await openAgentSignInTerminal(selectedSessionId, command);
        return;
    }
    await tryCommand(translate('accounts.signIn.copyFailed'), async () => {
        await writeClipboardText(command);
        pushToast('info', translate('accounts.signIn.copied', { command }), { history: false });
    });
}
