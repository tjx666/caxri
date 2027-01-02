import type { CaxriBotOpenTarget, CommandId, ServerEvent } from '@caxri/protocol';

/**
 * Split out of `workbench.ts` (source-layout / ESLint `max-lines`): this interface's own callers still live there, and
 * keeping it separate keeps `workbench.ts` within the repository's line budget.
 */
export interface WorkbenchEventHandlers {
    /**
     * Runs a command id pushed by the native menu, honouring the modal guard. `wasViaAccelerator` forwards whether the
     * menu item fired from its keyboard accelerator rather than a mouse/touch click, so the caller can apply the
     * editable-focus shortcut policy only to the accelerator path.
     */
    onCommand(command: CommandId, wasViaAccelerator: boolean): void;
    /**
     * Applies an authenticated Server open request after Main redeemed its one-use target. `focusEditor` is the opening
     * caller's intent, forwarded unchanged from `desktop.openFile`; a `directory` kind with a `path` asks to reveal
     * that directory in Files.
     */
    onDesktopOpen(
        request: Extract<ServerEvent, { event: 'desktop.openRequested' }>['payload'],
    ): void;
    /**
     * Switches the main window to the Caxri Bot Rail view, optionally opening its Inbox and focusing the first item
     * (from native menu items, desktop notification clicks, or `caxriBot.open` IPC requests).
     */
    onCaxriBotOpen(target?: CaxriBotOpenTarget): void;
}
