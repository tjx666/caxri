import { useHomeNoticeDiagnosticsFlush } from './use-home-notice-diagnostics';

/**
 * Renders nothing; mounted once under `MobileClientProvider` so queued update-banner diagnostics flush once connected.
 */
export const HomeNoticeDiagnosticsReporter = () => {
    useHomeNoticeDiagnosticsFlush();
    return null;
};
