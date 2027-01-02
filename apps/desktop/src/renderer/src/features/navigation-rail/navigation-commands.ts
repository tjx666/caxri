import { useChromeLayoutStore } from '../../stores/chrome-layout';
import { closeSettings, openSettings, useDialogStore } from '../../stores/dialogs';
import type { AppNavigationView } from '../../stores/navigation/navigation-view';
import { useNavigationViewStore } from '../../stores/navigation/navigation-view';

/**
 * Switches the main window to a top-level Navigation Rail view, keeping `settingsPageOpen`, Zen Mode, and focus handoff
 * synchronized across every entry point (Rail clicks, keyboard shortcuts, and Command Palette).
 */
export function showNavigationView(
    view: AppNavigationView,
    options?: { restoreFocus?: boolean },
): void {
    if (view === 'settings') {
        openSettings();
        return;
    }
    const restoreFocus = options?.restoreFocus ?? true;
    if (useDialogStore.getState().settingsPageOpen) {
        useDialogStore.setState({ settingsPageOpen: false });
    }
    useNavigationViewStore.getState().activateView(view, { restoreFocus });
}

/**
 * Toggles the Settings Rail entry: clicking it while Settings is already active returns to the previous view.
 */
export function toggleSettingsNavigationView(): void {
    if (useNavigationViewStore.getState().activeView === 'settings') {
        closeSettings({ restoreFocus: true });
        return;
    }
    openSettings();
}

/**
 * Click handler for the Chat Rail icon: switches to Chat from another view, or collapses/expands Chat's Primary Side
 * Bar when Chat is already active (VS Code Activity Bar convention).
 */
export function activateChatRailItem(): void {
    if (useNavigationViewStore.getState().activeView === 'chat') {
        useChromeLayoutStore.getState().togglePrimarySidebar();
        return;
    }
    showNavigationView('chat');
}

/**
 * `Cmd+[` only toggles the active view's own left side bar so it never mutates a hidden view's sidebar behind the
 * user's back.
 */
export function toggleActiveViewSidebar(): void {
    if (useNavigationViewStore.getState().activeView !== 'chat') return;
    useChromeLayoutStore.getState().togglePrimarySidebar();
}

/**
 * `Cmd+Alt+U` only toggles Primary Side Bar Activity mode while Chat is active, so it never mutates a hidden view's
 * sidebar behind the user's back.
 */
export function toggleActiveViewActivityMode(): void {
    if (useNavigationViewStore.getState().activeView !== 'chat') return;
    useChromeLayoutStore.getState().togglePrimarySidebarActivityMode();
}

/**
 * Entering Zen Mode from a non-Chat view returns to Chat first so Zen always reveals the focused Session workspace.
 */
export function toggleZenModeForNavigation(): void {
    const isEntering = !useChromeLayoutStore.getState().zenMode;
    if (isEntering && useNavigationViewStore.getState().activeView !== 'chat') {
        showNavigationView('chat', { restoreFocus: false });
    }
    useChromeLayoutStore.getState().toggleZenMode();
}

/**
 * Intercepts `Cmd+W` while a non-Chat full-page view is active so the chord never closes an unseen Workbench tab
 * underneath. Returns whether the chord was handled.
 */
export function didHandleTabCloseForNonChatView(): boolean {
    const activeView = useNavigationViewStore.getState().activeView;
    const isSettingsOpen = useDialogStore.getState().settingsPageOpen;
    if (activeView === 'chat' && !isSettingsOpen) return false;
    if (activeView === 'settings' || isSettingsOpen) {
        closeSettings({ restoreFocus: true });
        return true;
    }
    showNavigationView('chat', { restoreFocus: true });
    return true;
}

/**
 * Ensures the Chat workspace is visible when a command or external open targets a Session or file.
 */
export function revealChatWorkspace(): void {
    if (
        useNavigationViewStore.getState().activeView === 'chat' &&
        !useDialogStore.getState().settingsPageOpen
    )
        return;
    showNavigationView('chat', { restoreFocus: false });
}
