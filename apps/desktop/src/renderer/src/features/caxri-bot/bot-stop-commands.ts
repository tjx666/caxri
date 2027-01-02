import { translate } from '../../i18n';
import { caxri } from '../../lib/caxri';
import { caxriQueryKey, queryClient } from '../../queries/client';
import { useNavigationViewStore } from '../../stores/navigation/navigation-view';
import { tryCommand } from '../../stores/toasts';
import { showNavigationView } from '../navigation-rail/navigation-commands';
import { clearCaxriBotRuntime } from './bot-client';

/**
 * Stops Caxri Bot from anywhere in the window (Bot More menu, Command Palette, or native View menu). Checks
 * `bot.status` first so a working turn asks before ending, then clears the in-window Bot snapshot and leaves the Bot
 * Rail view if it is currently showing.
 */
export async function stopBotFromWorkbench(): Promise<void> {
    const failureTitle = translate('caxriBot.commands.stopFailed');
    const status = await tryCommand(failureTitle, () => caxri.request('bot.status', {}));
    if (status === undefined) return;
    if (status.state === 'working') {
        const isConfirmed = await tryCommand(failureTitle, () =>
            caxri.window.showConfirm({
                title: translate('caxriBot.commands.stopTurnTitle'),
                message: translate('caxriBot.commands.stopTurnMessage'),
                confirmLabel: translate('caxriBot.commands.stopAndClose'),
            }),
        );
        if (isConfirmed !== true) return;
    }
    const result = await tryCommand(failureTitle, () => caxri.request('caxriBot.stop'));
    if (result === undefined) return;
    clearCaxriBotRuntime();
    // Fire-and-forget: status refresh keeps the Navigation Rail indicator current immediately after stop.
    void queryClient.invalidateQueries({ queryKey: caxriQueryKey('bot.status', {}) });
    if (useNavigationViewStore.getState().activeView === 'bot') {
        showNavigationView('chat');
    }
}
