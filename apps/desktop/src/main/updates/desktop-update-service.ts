import { basename, join } from 'node:path';
import process from 'node:process';

import type { ProjectTransferExportResult, ServerEvent } from '@caxri/protocol';
import { errorMessage } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { errorLogFields, logEventCatalog } from '@caxri/system';
import type { MessageBoxOptions } from 'electron';
import { app, BrowserWindow, dialog, net, powerMonitor, shell } from 'electron';

import { createAcceptanceUpdateFixture } from '../acceptance/update';
import type { DesktopServerConnection } from '../connection/server-connection';
import { translateMain } from '../locale';
import type { createMainQuitHandler, createQuitIntent } from '../main-quit-wiring';
import { didUpdateReadinessChange } from '../menu/update-readiness';
import { exportProjectsAndSessions } from '../native-file-dialogs';
import { netRequestFetch } from '../net-request-fetch';
import type { ManualRedirectFetch } from '../public-https-fetch';
import { packagedSourceMapFlavor } from '../source-map-flavor';
import { offerMoveToApps } from './move-to-apps';
import type { InPlaceInstallTarget } from './update-install';
import {
    collectInPlaceInstallReport,
    launchInPlaceInstall,
    resolveInPlaceInstallTarget,
    stagedUpdateResetReason,
    stageUpdateBundle,
} from './update-install';
import { recordLaunchVersion } from './update-launch-version';
import type { UpdateFetch } from './update-service-contract';
import { createUpdateStateLogGate } from './update-state-log';
import { UpdateService } from './updates';

const EXPORT_BUTTON = 0;
const UPDATE_BUTTON = 1;
const CANCEL_BUTTON = 2;
const MANUAL_REDIRECT_TIMEOUT_MS = 15_000;

function plainHeaders(headers: HeadersInit | undefined): Record<string, string> | undefined {
    if (!headers) return undefined;
    return Object.fromEntries(new Headers(headers).entries());
}

/**
 * Routes update requests through Electron's network stack so the system proxy applies. Manual-redirect probes (the
 * GitHub latest-release `HEAD` fallback) use `net.request` because `net.fetch` rejects on redirects without exposing
 * their `Location` header; normal API, checksum, and streamed `Range` DMG downloads use `net.fetch`.
 */
export function createDesktopUpdateFetch(dependencies?: {
    fetch?: typeof net.fetch;
    manualRedirectFetch?: ManualRedirectFetch;
}): UpdateFetch {
    const electronFetch = dependencies?.fetch ?? ((input, init) => net.fetch(input, init));
    const manualRedirectFetch = dependencies?.manualRedirectFetch ?? netRequestFetch;
    return (input, init) => {
        if (init?.redirect === 'manual') {
            return manualRedirectFetch(input, {
                headers: plainHeaders(init.headers),
                method: init.method === 'HEAD' ? 'HEAD' : 'GET',
                signal: init.signal ?? AbortSignal.timeout(MANUAL_REDIRECT_TIMEOUT_MS),
            });
        }
        return electronFetch(input, init);
    };
}

/**
 * Warns before restarting into an update that clears the Project and Session list, and offers the export that lets the
 * user bring them back. Exporting returns to the same prompt with the saved path, so the user still decides whether to
 * update; resolves `true` only for `Update Anyway`.
 */
export async function shouldInstallDataResettingUpdate(input: {
    exportProjects(): Promise<ProjectTransferExportResult | null>;
    showMessageBox(options: MessageBoxOptions): Promise<{ response: number }>;
    version: string;
}): Promise<boolean> {
    let detail = translateMain('desktop.updateDataReset.detail');
    let isExported = false;
    for (;;) {
        // eslint-disable-next-line no-await-in-loop -- one modal prompt at a time; each answer decides whether to ask again
        const { response } = await input.showMessageBox({
            type: 'warning',
            message: translateMain('desktop.updateDataReset.message', { version: input.version }),
            detail,
            buttons: [
                translateMain('desktop.updateDataReset.export'),
                translateMain('desktop.updateDataReset.update'),
                translateMain('desktop.updateDataReset.cancel'),
            ],
            defaultId: isExported ? UPDATE_BUTTON : EXPORT_BUTTON,
            cancelId: CANCEL_BUTTON,
        });
        if (response === UPDATE_BUTTON) return true;
        if (response !== EXPORT_BUTTON) return false;
        try {
            // eslint-disable-next-line no-await-in-loop -- the prompt reopens only after the export finished
            const result = await input.exportProjects();
            if (result) {
                isExported = true;
                detail = translateMain('desktop.updateDataReset.exported', { path: result.path });
            }
        } catch (error) {
            detail = translateMain('desktop.updateDataReset.exportFailed', {
                message: errorMessage(error, String(error)),
            });
        }
    }
}

/**
 * Builds the app's update service: enabled only when packaged, downloading into the profile, logging every state but
 * download progress, and publishing each state to the Workbench as `updates.state`. On macOS it also stages each
 * verified release for the in-place install that `Restart to Update` and an ordinary quit perform, and asks before
 * installing one that would clear the Project and Session list.
 */
export function createDesktopUpdateService(options: {
    currentVersion: string;
    logger: () => StructuredLogger | undefined;
    quitIntent: ReturnType<typeof createQuitIntent>;
    /**
     * Rebuilds the native menu, whose update item reads `View Update…` while a verified update is ready.
     */
    refreshMenu: () => Promise<void>;
    requestAppQuit: ReturnType<typeof createMainQuitHandler>;
    sendEvent: (event: ServerEvent) => void;
    /**
     * Read only once a data-resetting update is confirmed, long after Server Core attached.
     */
    server: () => Pick<DesktopServerConnection, 'request'>;
    userDataPath: string;
}): UpdateService {
    const { userDataPath } = options;
    const downloadDirectory = join(userDataPath, 'updates');
    const logInstall = (level: 'error' | 'info', fields: Record<string, number | string>) =>
        options.logger()?.write(level, logEventCatalog.updates.install, { fields });
    let installTarget: Promise<InPlaceInstallTarget> | undefined;
    const resolveTarget = () =>
        (installTarget ??= resolveInPlaceInstallTarget({
            executablePath: app.getPath('exe'),
            isPackaged: app.isPackaged,
            platform: process.platform,
        }));
    let stagedPath: string | undefined;
    /**
     * The version whose in-place install failed on the previous run. Offering the same restart again would fail the
     * same way, so that version installs from the DMG instead.
     */
    let failedInstallVersion: string | undefined;

    const logGate = createUpdateStateLogGate();
    const service = new UpdateService({
        acceptanceDiscovery: createAcceptanceUpdateFixture({
            environment: process.env,
            isPackaged: app.isPackaged,
            userDataPath,
        }),
        confirmDataReset: (version) =>
            shouldInstallDataResettingUpdate({
                exportProjects: () =>
                    exportProjectsAndSessions({
                        dialog,
                        exportPath: (destination) =>
                            options.server().request('projectTransfer.exportPath', { destination }),
                        window: BrowserWindow.getFocusedWindow() ?? undefined,
                    }),
                showMessageBox: (box) => dialog.showMessageBox(box),
                version,
            }),
        currentVersion: options.currentVersion,
        downloadDirectory,
        enabled: app.isPackaged,
        fetch: createDesktopUpdateFetch(),
        openPath: (path) => shell.openPath(path),
        prepareInstall: async ({ dmgPath, version }) => {
            stagedPath = undefined;
            const target = await resolveTarget();
            if (version === failedInstallVersion || target.kind === 'unavailable') {
                logInstall('info', {
                    phase: 'stage',
                    outcome:
                        target.kind === 'unavailable' ? target.reason : 'previous-install-failed',
                    version,
                });
                return { installMode: 'manual' };
            }
            const startedAt = Date.now();
            try {
                stagedPath = await stageUpdateBundle({
                    bundlePath: target.bundlePath,
                    dmgPath,
                    stagingDirectory: join(downloadDirectory, 'staged'),
                    version,
                });
                const resetReason = await stagedUpdateResetReason({
                    bundlePath: target.bundlePath,
                    stagedPath,
                });
                logInstall('info', {
                    phase: 'stage',
                    outcome: resetReason ? 'staged-resets-data' : 'staged',
                    ...(resetReason && { resetReason }),
                    version,
                    durationMs: Date.now() - startedAt,
                });
                return resetReason
                    ? { installMode: 'restart', resetsData: true }
                    : { installMode: 'restart' };
            } catch (error) {
                logInstall('error', {
                    phase: 'stage',
                    outcome: 'stage-failed',
                    version,
                    durationMs: Date.now() - startedAt,
                    ...errorLogFields(error),
                });
                return { installMode: 'manual' };
            }
        },
        launchInstall: async ({ relaunch, version }) => {
            const target = await resolveTarget();
            if (!stagedPath || target.kind === 'unavailable') return;
            logInstall('info', {
                phase: 'launch',
                outcome: relaunch ? 'restart' : 'quit',
                version,
            });
            await launchInPlaceInstall({
                bundlePath: target.bundlePath,
                fromVersion: options.currentVersion,
                pid: process.pid,
                relaunch,
                stagedPath,
                toVersion: version,
                updatesDirectory: downloadDirectory,
            });
        },
        restartToUpdate: async (restart) => {
            const intent = restart?.remote ? 'remote-update' : 'update';
            options.quitIntent.set(intent);
            const outcome = await options.requestAppQuit(); // A pending ordinary quit may answer instead.
            if (outcome !== 'stopped' && options.quitIntent.current() === intent)
                options.quitIntent.set('user');
        },
        sourceMapFlavor: packagedSourceMapFlavor(),
        onState: (state) => {
            const logFields = state.status === 'downloading' ? undefined : logGate(state);
            if (logFields)
                options
                    .logger()
                    ?.write(
                        state.status === 'error' ? 'error' : 'info',
                        logEventCatalog.updates.state,
                        { fields: logFields },
                    );
            options.sendEvent({ event: 'updates.state', payload: state });
            if (didUpdateReadinessChange(state)) void options.refreshMenu();
        },
    });
    // Packaged only: an unpackaged checkout's version is whatever package.json says and would announce itself.
    if (app.isPackaged) {
        void recordLaunchVersion(userDataPath, options.currentVersion).then((updatedFrom) => {
            if (updatedFrom !== undefined) service.announceUpdatedFrom(updatedFrom);
        });
        void resolveTarget()
            .then((target) =>
                target.kind === 'available'
                    ? collectInPlaceInstallReport(downloadDirectory, basename(target.bundlePath))
                    : undefined,
            )
            .then((report) => {
                if (!report) return;
                if (report.outcome !== 'installed') failedInstallVersion = report.to;
                logInstall(report.outcome === 'installed' ? 'info' : 'error', {
                    phase: 'apply',
                    outcome: report.outcome,
                    from: report.from,
                    to: report.to,
                });
            });
    }
    return service;
}

/**
 * Runs once the primary window first shows: starts the automatic update check and offers to move Caxri into
 * Applications, so neither competes with the startup window.
 */
export function startAppUpdates(
    service: UpdateService,
    options: { quitIntent: ReturnType<typeof createQuitIntent>; userDataPath: string },
): void {
    service.startAutomaticCheck({
        isE2E: process.env.CAXRI_E2E === '1',
        subscribeResume: (onResume) => powerMonitor.on('resume', onResume),
    });
    void offerMoveToApps({
        prepareRelaunch: () => options.quitIntent.set('relaunch'),
        restoreQuitIntent: () => options.quitIntent.set('user'),
        userDataPath: options.userDataPath,
    });
}
