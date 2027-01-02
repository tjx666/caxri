import { createStore } from '../../lib/store';

/**
 * Top-level tabs hosted inside the Accounts & Usage Navigation Rail view.
 */
export type AccountsViewTab = 'accounts' | 'usage';

interface AccountsViewState {
    activeTab: AccountsViewTab;
    setActiveTab: (tab: AccountsViewTab) => void;
}

/**
 * Keeps the user's selected sub-view (`Accounts` vs `Usage`) across Rail switches while letting the heavy sub-views
 * unmount when hidden so background polling pauses automatically.
 */
export const useAccountsViewStore = createStore<AccountsViewState>('accounts-view', (set) => ({
    activeTab: 'accounts',
    setActiveTab: (activeTab) => set({ activeTab }),
}));

export function setAccountsViewTab(tab: AccountsViewTab): void {
    useAccountsViewStore.getState().setActiveTab(tab);
}
