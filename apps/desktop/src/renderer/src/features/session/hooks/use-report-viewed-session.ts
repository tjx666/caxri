import { useEffect } from 'react';

import { useDialogStore } from '../../../stores/dialogs';
import { useNavigationViewStore } from '../../../stores/navigation/navigation-view';
import { reportViewedSession } from '../window-viewing-commands';

/**
 * Reports which Session (or Caxri Bot view) this window shows whenever it changes, including the first render and a
 * switch to none. Takes the selected Session ID rather than reading `useWorkbenchStore`, so the Workbench (which
 * already subscribes to the selection) is the only caller and nothing else re-renders for it.
 */
export function useReportViewedSession(selectedSessionId: string | undefined): void {
    const activeView = useNavigationViewStore((state) => state.activeView);
    const isSettingsOpen = useDialogStore((state) => state.settingsPageOpen);
    const isBotView = activeView === 'bot' && !isSettingsOpen;
    const reportedSessionId = isBotView ? null : (selectedSessionId ?? null);
    useEffect(() => {
        // Fire-and-forget: the report is best effort and swallows its own failure.
        void reportViewedSession(reportedSessionId, { viewingBot: isBotView });
    }, [isBotView, reportedSessionId]);
}
