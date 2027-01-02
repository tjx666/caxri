import { createStore } from '../../lib/store';

/**
 * Width of the persistent left Navigation Rail in CSS pixels when shown in the primary window.
 */
export const NAVIGATION_RAIL_WIDTH = 48;

/**
 * Window key Desktop Main assigns to the primary Workbench window
 * (`apps/desktop/src/main/window-presence-registry.ts`). Tear-off windows receive generated keys (`win-*`) and stay
 * lightweight single-Session windows without the Rail.
 */
const PRIMARY_WINDOW_KEY = 'main';

/**
 * Top-level full-page views hosted beside the Navigation Rail.
 */
export type AppNavigationView = 'chat' | 'bot' | 'accounts' | 'settings';

type NonSettingsNavigationView = Exclude<AppNavigationView, 'settings'>;

export function isPrimaryWorkbenchWindow(windowKey: string | undefined): boolean {
    return windowKey === undefined || windowKey === PRIMARY_WINDOW_KEY;
}

const VIEW_SELECTOR: Record<AppNavigationView, string> = {
    chat: '[data-navigation-view="chat"]',
    bot: '[data-navigation-view="bot"]',
    accounts: '[data-navigation-view="accounts"]',
    settings: '[data-navigation-view="settings"], [data-settings-page]',
};

const RESTORE_BYPASS_SELECTOR: Record<AppNavigationView, string> = {
    chat: '[data-navigation-view="chat"], [data-navigation-rail], [data-command-palette]',
    bot: '[data-navigation-view="bot"], [data-navigation-rail], [data-command-palette]',
    accounts: '[data-navigation-view="accounts"], [data-navigation-rail], [data-command-palette]',
    settings:
        '[data-navigation-view="settings"], [data-settings-page], [data-navigation-rail], [data-command-palette]',
};

/**
 * Last focused element per top-level view. Kept outside the store: DOM nodes are neither serializable nor render state.
 */
const focusByView = new Map<AppNavigationView, HTMLElement>();

function captureLeavingViewFocus(leavingView: AppNavigationView): void {
    if (typeof document === 'undefined' || typeof HTMLElement === 'undefined') return;
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || focused === document.body) {
        focusByView.delete(leavingView);
        return;
    }
    if (focused.closest(VIEW_SELECTOR[leavingView]) !== null) {
        focusByView.set(leavingView, focused);
        // Keep-alive views hide with `content-visibility: hidden` + `visibility: hidden`; blurring prevents a focused
        // Terminal or input in the hidden layer from swallowing subsequent keystrokes.
        focused.blur();
        return;
    }
    if (focused.closest('[data-navigation-rail], [data-command-palette]')) return;
    focusByView.set(leavingView, focused);
}

/**
 * Deferred a frame so the entering view has un-hidden before focus moves into it. A target that disappeared or sits
 * inside a hidden surface is skipped, and focus that already moved intentionally (for example into a newly opened
 * dialog) is preserved.
 */
function restoreEnteringViewFocus(
    enteringView: AppNavigationView,
    leavingView: AppNavigationView,
): void {
    const element = focusByView.get(enteringView);
    focusByView.delete(enteringView);
    if (!element || typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined')
        return;
    requestAnimationFrame(() => {
        if (!element.isConnected || element.closest('[hidden]')) return;
        const active = document.activeElement;
        if (
            active &&
            active !== document.body &&
            !active.closest(RESTORE_BYPASS_SELECTOR[leavingView])
        )
            return;
        element.focus({ preventScroll: true });
    });
}

export interface NavigationViewState {
    activeView: AppNavigationView;
    /**
     * Last non-Settings view visited, so leaving Settings (`Escape` or toggling the Settings Rail icon) returns to it.
     */
    previousView: NonSettingsNavigationView;
    activateView(view: AppNavigationView, options?: { restoreFocus?: boolean }): void;
    returnFromSettings(options?: { restoreFocus?: boolean }): void;
}

export const useNavigationViewStore = createStore<NavigationViewState>(
    'navigation-view',
    (set, get) => ({
        activeView: 'chat',
        previousView: 'chat',
        activateView(view, options) {
            const current = get().activeView;
            if (current === view) return;
            captureLeavingViewFocus(current);
            const nextPrevious = current === 'settings' ? get().previousView : current;
            set({ activeView: view, previousView: nextPrevious });
            if (options?.restoreFocus) restoreEnteringViewFocus(view, current);
            else focusByView.delete(view);
        },
        returnFromSettings(options) {
            if (get().activeView !== 'settings') return;
            const target = get().previousView;
            captureLeavingViewFocus('settings');
            set({ activeView: target });
            if (options?.restoreFocus) restoreEnteringViewFocus(target, 'settings');
            else focusByView.delete(target);
        },
    }),
);

/**
 * Test-only reset for module-level focus memory.
 */
export function resetNavigationFocusMemoryForTests(): void {
    focusByView.clear();
}
