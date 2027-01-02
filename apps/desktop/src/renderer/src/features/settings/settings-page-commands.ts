import { isEditableEventTarget } from '../../lib/keybindings';
import { useDialogStore } from '../../stores/dialogs';
import { getBootstrap } from '../../stores/selectors';
import { revealChatWorkspace } from '../navigation-rail/navigation-commands';

/**
 * Whether `settings.close` may take the key that triggered it. `Escape` inside a dialog belongs to that dialog, which
 * renders outside the page; the one exception is the Command Palette running this command. A text control keeps its own
 * `Escape`, except an empty Settings search field: a non-empty one clears itself first (`SettingsSearchInput`), and an
 * empty one has nothing left to do with it.
 */
export function canCloseSettingsPage(): boolean {
    if (!useDialogStore.getState().settingsPageOpen) return false;
    const focused = document.activeElement;
    if (!focused || focused === document.body) return true;
    // The Command Palette marks itself closed before it runs a command, so an open one is a keystroke typed into it.
    if (focused.closest('[data-command-palette]')) return !useDialogStore.getState().paletteOpen;
    if (isEditableEventTarget(focused))
        return (
            focused instanceof HTMLInputElement &&
            Object.hasOwn(focused.dataset, 'settingsSearch') &&
            focused.value === ''
        );
    return focused.closest('[data-settings-page], [data-navigation-rail]') !== null;
}

/**
 * Opening a document in the selected Session is a request to look at it, so any non-Chat view steps aside. Closed when
 * the open starts rather than when its read lands, so a file read still in flight when the user switched views cannot
 * snap back behind their back.
 */
export function revealSelectedSessionWorkbench(sessionId: string): void {
    if (getBootstrap()?.selectedSessionId === sessionId) revealChatWorkspace();
}
