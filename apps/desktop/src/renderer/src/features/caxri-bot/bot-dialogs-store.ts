import { createStore } from '../../lib/store';

interface BotDialogsState {
    /**
     * The open Clear Caxri Bot Data dialog, carried as a bumped revision so each open re-reads what there is to clear
     * and starts from the default selection instead of the previous one.
     */
    clearDataRequestId?: number;
    /**
     * The last revision handed out. It keeps counting while the dialog is closed, so no two opens share an ID.
     */
    lastClearDataRequestId: number;
}

/**
 * Dialog state owned by the Caxri Bot surface.
 */
export const useBotDialogsStore = createStore<BotDialogsState>('bot-dialogs', () => ({
    lastClearDataRequestId: 0,
}));

export function openBotClearData(): void {
    useBotDialogsStore.setState((state) => ({
        clearDataRequestId: state.lastClearDataRequestId + 1,
        lastClearDataRequestId: state.lastClearDataRequestId + 1,
    }));
}

/**
 * Closes the Clear Caxri Bot Data dialog. A clear that finishes after the user closed the dialog and opened it again
 * passes its own request ID, so it does not close the newer one.
 */
export function closeBotClearData(requestId?: number): void {
    useBotDialogsStore.setState((state) =>
        requestId === undefined || state.clearDataRequestId === requestId
            ? { clearDataRequestId: undefined }
            : state,
    );
}
