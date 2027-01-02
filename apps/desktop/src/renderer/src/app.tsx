import { useEffect } from 'react';

import { runCommand } from './commands/execute';
import { useCommandShortcuts } from './commands/use-command-shortcuts';
import { CaxriLogo } from './components/caxri-logo';
import { HoverCardProvider } from './components/ui/hover-card';
import { TooltipProvider } from './components/ui/tooltip';
import { AccountsView } from './features/accounts/accounts-view';
import { AgentActionsDialog } from './features/agent-actions/agent-actions-dialog';
import { subscribeAgentChatPatches } from './features/agent-chat/agent-chat-client';
import { AgentChatPortal } from './features/agent-chat/portal/agent-chat-portal';
import { AgentChatWaitingPopup } from './features/agent-chat/waiting/agent-chat-waiting-popup';
import { AgentMessageApprovalDialog } from './features/agent-inbox/agent-message-approval-dialog';
import { subscribeHeldMessageQueue } from './features/agent-inbox/agent-message-approval-store';
import { SecretRequestCards } from './features/agent-secrets/secret-request-cards';
import { BugReportDialog } from './features/bug-report/bug-report-dialog';
import { BotClearDataDialog } from './features/caxri-bot/bot-clear-data-dialog';
import { openBotInbox } from './features/caxri-bot/bot-commands';
import { BotHandoverDialog } from './features/caxri-bot/bot-handover-dialog';
import { CaxriBotView } from './features/caxri-bot/caxri-bot-view';
import { useBotManagedSessions } from './features/caxri-bot/hooks/use-bot-managed-sessions';
import { ConfirmationDialog } from './features/confirmations/confirmation-dialog';
import {
    openFileForSession,
    subscribeDocumentSaveFailureCleanup,
} from './features/editor/document-commands';
import { subscribeEditorBackups } from './features/editor/editor-backups';
import { scheduleCodeEditorPreload } from './features/editor/editor-loader';
import { useExternalDocumentSync } from './features/editor/external-sync';
import { subscribeUnsavedEditorRequests } from './features/editor/unsaved-editor-commands';
import { useEnvironmentTabOpener } from './features/environment-monitor/environment-monitor-page-request';
import { KeyboardShortcutsDialog } from './features/keyboard-shortcuts/keyboard-shortcuts-dialog';
import {
    revealChatWorkspace,
    showNavigationView,
} from './features/navigation-rail/navigation-commands';
import { NavigationRail } from './features/navigation-rail/navigation-rail';
import { CommandPalette } from './features/palette/command-palette';
import { PathBrowserDialog } from './features/path-browser/path-browser-dialog';
import { PerformanceOverlay } from './features/performance-monitor/performance-overlay';
import { useDeliveryFocusRefresh } from './features/primary-sidebar/hooks/use-delivery-focus-refresh';
import { useTranslucentSidebar } from './features/primary-sidebar/hooks/use-translucent-sidebar';
import { PrimarySidebar } from './features/primary-sidebar/primary-sidebar';
import { ProjectIconDialog } from './features/primary-sidebar/project-icon-dialog';
import { ProjectSearchDialog } from './features/project-search/project-search-dialog';
import { RendererPerformanceProfiler } from './features/renderer-performance/renderer-performance-profiler';
import { ScreencastOverlay } from './features/screencast/screencast-overlay';
import { SecondarySidebar } from './features/secondary-sidebar/secondary-sidebar';
import { useIsSecondarySidebarShown } from './features/secondary-sidebar/secondary-sidebar-visibility';
import { useStatusOnNewPullRequest } from './features/secondary-sidebar/status-on-new-pull-request';
import { AirplaneModeDialog } from './features/session/airplane-mode/airplane-mode-dialog';
import { ArchivedSessionsDialog } from './features/session/archived-sessions-dialog';
import { CreateSessionDialog } from './features/session/create-session-dialog';
import { CreateSessionResumeBanner } from './features/session/create-session-resume-banner';
import { createDesktopOpenQueue } from './features/session/desktop-open';
import { useFreshChatDiscardOnLeave } from './features/session/hooks/use-fresh-chat-discard-on-leave';
import { useSessionLookTracker } from './features/session/hooks/use-session-look-tracker';
import { useSessionMruSwitcherLifecycle } from './features/session/hooks/use-session-mru-switcher-lifecycle';
import { useSessionNavigationHistory } from './features/session/hooks/use-session-navigation-history';
import { useSessionAttentionAcknowledgement } from './features/session/session-attention';
import { didSelectSession } from './features/session/session-commands';
import { SessionMruSwitcher } from './features/session/session-mru-switcher';
import { offerQuitStoppedRestore } from './features/session/session-quit-restore-commands';
import { SessionSearchDialog } from './features/session/session-search/session-search-dialog';
import { subscribeClaudeWindowsDefaultNotice } from './features/settings/claude-windows/claude-windows-default-notice';
import { SettingsPageHost } from './features/settings/settings-page-host';
import { subscribeShareRequests } from './features/share/share-request-store';
import { ShareToSessionDialog } from './features/share/share-to-session-dialog';
import { ConnectSshHostDialog } from './features/ssh-host/connect-ssh-host-dialog';
import { subscribeFileWatchLimitAlerts } from './features/ssh-host/file-watch-limit-alert';
import { ProjectMachineDialog } from './features/ssh-host/project-machine-dialog';
import { SshHostFolderPickerDialog } from './features/ssh-host/ssh-host-folder-picker-dialog';
import { SshHostLayer } from './features/ssh-host/ssh-host-layer';
import { StatusBar } from './features/status-bar/status-bar';
import { ToastOutlet } from './features/toasts/toast-outlet';
import { UpdateDialog } from './features/updates/update-dialog';
import { useFileMutationReconciliation } from './features/view-containers/resource-explorer/file-operation-reconciliation';
import { revealDirectoryInFiles } from './features/view-containers/resource-explorer/reveal-in-files';
import { startViewEventBridge } from './features/view-containers/view-event-bridge';
import { useWindowZoomFactor } from './features/window-zoom/use-window-zoom-factor';
import { WindowZoomHud } from './features/window-zoom/window-zoom-hud';
import { LoadingScreen } from './features/workbench/loading-screen';
import { PanelDivider } from './features/workbench/panel-divider';
import { WorkbenchColumn } from './features/workbench/workbench-column';
import { activeWorkbenchFocusElement } from './features/workbench/workbench-focus';
import { WorkbenchRootPrompt } from './features/workbench/workbench-root-prompt';
import { useZenModeLifecycle } from './features/zen-mode/use-zen-mode-lifecycle';
import { ZenExitButton } from './features/zen-mode/zen-exit-button';
import { useStartupLoaderRemoval } from './hooks/use-startup-loader-removal';
import { useWorkbenchAppearance } from './hooks/use-workbench-appearance';
import { useTranslation } from './i18n';
import { registerPickerFallbackFocus } from './lib/picker-final-focus';
import { cn } from './lib/utilities';
import { queryClient } from './queries/client';
import { useGitDecorationSync } from './queries/git-decoration-sync';
import { useRuntimeQueryInvalidation } from './queries/invalidation';
import {
    isPrimarySidebarShown,
    PRIMARY_SIDEBAR_DEFAULT_WIDTH,
    PRIMARY_SIDEBAR_MAX_WIDTH,
    PRIMARY_SIDEBAR_MIN_WIDTH,
    SECONDARY_SIDEBAR_DEFAULT_WIDTH,
    SECONDARY_SIDEBAR_MAX_WIDTH,
    SECONDARY_SIDEBAR_MIN_WIDTH,
    useChromeLayoutStore,
    useChromeViewportClamp,
} from './stores/chrome-layout';
import { useDialogStore } from './stores/dialogs';
import { subscribeEnvironment } from './stores/environment';
import { subscribeHostPreferences } from './stores/host-preferences';
import { NAVIGATION_RAIL_WIDTH, useNavigationViewStore } from './stores/navigation/navigation-view';
import { useIsFullScreen, useIsPrimaryWindow } from './stores/selectors';
import { syncWindowFullScreen } from './stores/window-full-screen';
import {
    initializeWorkbench,
    subscribeWorkbenchEnvironments,
    subscribeWorkbenchEvents,
    useWorkbenchStore,
} from './stores/workbench';

/**
 * Attaches to the Server and keeps the snapshot current. `initialize` is single-flight, so React StrictMode's double
 * mount issues one `app.bootstrap` request rather than two.
 */
function useRuntimeAttachment(): void {
    useEffect(() => {
        const desktopOpenQueue = createDesktopOpenQueue({
            openFile: async (sessionId, path, options) => {
                return openFileForSession(sessionId, path, {
                    ...(options?.location && { location: options.location }),
                    ...(options?.focusEditor && { focus: true }),
                    ...(options?.showPreview && { showPreview: true }),
                });
            },
            revealDirectory: revealDirectoryInFiles,
            selectSession: didSelectSession,
        });
        // Fire-and-forget: initializeWorkbench() catches its own Server request failures.
        void initializeWorkbench();
        const unsubscribe = subscribeWorkbenchEvents({
            onCommand: (command, wasViaAccelerator) =>
                runCommand(command, undefined, { viaAccelerator: wasViaAccelerator }),
            onCaxriBotOpen: (target) => {
                if (target === 'inbox') openBotInbox();
                else showNavigationView('bot');
            },
            onDesktopOpen: ({ focusEditor, kind, location, path, sessionId, showPreview }) => {
                revealChatWorkspace();
                // Fire-and-forget: a rejection here surfaces through the global
                // `unhandledrejection` reporter (see renderer-error-reporter.ts), which is the
                // established pattern for one-shot Server-triggered opens.
                void desktopOpenQueue.enqueue({
                    sessionId,
                    ...(path && { path }),
                    ...(kind === 'directory' && { kind }),
                    ...(location && { location }),
                    ...(focusEditor && { focusEditor: true }),
                    ...(showPreview && { showPreview: true }),
                });
            },
        });
        // Fire-and-forget: syncWindowFullScreen() swallows its own request failure.
        void syncWindowFullScreen();
        return unsubscribe;
    }, []);
}

/**
 * Mounts the hooks that follow the selected Session without rendering anything. They live in this leaf instead of `App`
 * so a Session switch or an activity update on the selected record re-renders this null component rather than the whole
 * shell and every child below it.
 */
function SessionEffects({ isAttached }: { isAttached: boolean }) {
    useFileMutationReconciliation(isAttached);
    useBotManagedSessions(isAttached);
    useSessionNavigationHistory();
    useSessionAttentionAcknowledgement();
    useSessionLookTracker();
    useDeliveryFocusRefresh();
    useGitDecorationSync();
    return null;
}

/**
 * The Chat workspace grid's columns inside the top-level stage. When the Primary Side Bar is visible, its column spans
 * `rail + primarySidebarWidth` so its 36px header runs unbroken across the traffic-light inset from `x = 0`; when the
 * Primary Side Bar is collapsed in the primary window, a leading `var(--navigation-rail-width)` column reserves space
 * for the persistent Rail and renders the matching 36px title-bar drag cap above it.
 */
function chatWorkspaceGridClassName({
    hasNavigationRail,
    isPrimarySidebarVisible,
    isSecondarySidebarVisible,
}: {
    hasNavigationRail: boolean;
    isPrimarySidebarVisible: boolean;
    isSecondarySidebarVisible: boolean;
}): string {
    if (isPrimarySidebarVisible && isSecondarySidebarVisible)
        return 'grid-cols-[calc(var(--navigation-rail-width)+var(--primary-sidebar-width,230px))_0px_minmax(320px,1fr)_0px_var(--secondary-sidebar-width,310px)]';
    if (isPrimarySidebarVisible)
        return 'secondary-sidebar-collapsed grid-cols-[calc(var(--navigation-rail-width)+var(--primary-sidebar-width,230px))_0px_minmax(320px,1fr)]';
    if (hasNavigationRail && isSecondarySidebarVisible)
        return 'primary-sidebar-collapsed grid-cols-[var(--navigation-rail-width)_minmax(320px,1fr)_0px_var(--secondary-sidebar-width,310px)]';
    if (hasNavigationRail)
        return 'primary-sidebar-collapsed secondary-sidebar-collapsed grid-cols-[var(--navigation-rail-width)_minmax(320px,1fr)]';
    if (isSecondarySidebarVisible)
        return 'primary-sidebar-collapsed grid-cols-[minmax(320px,1fr)_0px_var(--secondary-sidebar-width,310px)]';
    return 'primary-sidebar-collapsed secondary-sidebar-collapsed grid-cols-[minmax(320px,1fr)]';
}

function ChatWorkspaceStage({
    hasNavigationRail,
    isChatView,
    isPrimarySidebarVisible,
    isSecondarySidebarVisible,
    primarySidebarWidth,
    secondarySidebarWidth,
}: {
    hasNavigationRail: boolean;
    isChatView: boolean;
    isPrimarySidebarVisible: boolean;
    isSecondarySidebarVisible: boolean;
    primarySidebarWidth: number;
    secondarySidebarWidth: number;
}) {
    const { t } = useTranslation();
    return (
        <div
            className={cn(
                'chat-workspace-view absolute inset-0 grid grid-rows-[minmax(0,1fr)]',
                chatWorkspaceGridClassName({
                    hasNavigationRail,
                    isPrimarySidebarVisible,
                    isSecondarySidebarVisible,
                }),
            )}
            data-navigation-view="chat"
            hidden={!isChatView}
        >
            {!isPrimarySidebarVisible && hasNavigationRail && (
                <div
                    aria-hidden="true"
                    className="collapsed-primary-sidebar-titlebar navigation-rail-top-cap h-9 bg-title-bar-active-background [-webkit-app-region:drag] window-inactive:bg-title-bar-inactive-background"
                />
            )}
            {isPrimarySidebarVisible && (
                <>
                    <RendererPerformanceProfiler surface="primary-sidebar">
                        <PrimarySidebar hasNavigationRail={hasNavigationRail} />
                    </RendererPerformanceProfiler>
                    <PanelDivider
                        ariaLabel={t('workbench.resizePrimarySidebar')}
                        size={primarySidebarWidth}
                        min={PRIMARY_SIDEBAR_MIN_WIDTH}
                        max={PRIMARY_SIDEBAR_MAX_WIDTH}
                        defaultSize={PRIMARY_SIDEBAR_DEFAULT_WIDTH}
                        cssVariable="--primary-sidebar-width"
                        growDirection={1}
                        orientation="vertical"
                        onCommit={(width) =>
                            useChromeLayoutStore.getState().setPrimarySidebarWidth(width)
                        }
                    />
                </>
            )}
            <RendererPerformanceProfiler surface="workbench">
                <WorkbenchColumn />
            </RendererPerformanceProfiler>
            {/*
             * Hosted inside the Chat workspace layer so switching to Settings (or another top-level
             * Rail view) hides the Portal cleanly along with the rest of Chat.
             */}
            <AgentChatPortal hasNavigationRail={hasNavigationRail} />
            {isSecondarySidebarVisible && (
                <>
                    <PanelDivider
                        ariaLabel={t('workbench.resizeSecondarySidebar')}
                        size={secondarySidebarWidth}
                        min={SECONDARY_SIDEBAR_MIN_WIDTH}
                        max={SECONDARY_SIDEBAR_MAX_WIDTH}
                        defaultSize={SECONDARY_SIDEBAR_DEFAULT_WIDTH}
                        cssVariable="--secondary-sidebar-width"
                        growDirection={-1}
                        orientation="vertical"
                        onCommit={(width) =>
                            useChromeLayoutStore.getState().setSecondarySidebarWidth(width)
                        }
                    />
                    <RendererPerformanceProfiler surface="secondary-sidebar">
                        <SecondarySidebar />
                    </RendererPerformanceProfiler>
                </>
            )}
        </div>
    );
}

function appShellClassName({
    hasNavigationRail,
    isChatView,
    isFullScreen,
    isPrimarySidebarVisible,
    isZenMode,
}: {
    hasNavigationRail: boolean;
    isChatView: boolean;
    isFullScreen: boolean;
    isPrimarySidebarVisible: boolean;
    isZenMode: boolean;
}): string {
    return cn(
        'app-shell relative grid h-screen w-screen bg-background',
        hasNavigationRail && 'has-navigation-rail',
        !isChatView && 'settings-page-open',
        isChatView && isPrimarySidebarVisible && 'chat-sidebar-translucent',
        isZenMode
            ? cn('zen-mode grid-rows-[minmax(0,1fr)]', !isFullScreen && 'pt-9')
            : 'grid-rows-[minmax(0,1fr)_24px]',
    );
}

function AppStage({
    hasAccountsView,
    hasBotView,
    hasNavigationRail,
    isAccountsView,
    isBotView,
    isChatView,
    isFullScreen,
    isPrimarySidebarVisible,
    isSecondarySidebarVisible,
    primarySidebarWidth,
    secondarySidebarWidth,
}: {
    hasAccountsView: boolean;
    hasBotView: boolean;
    hasNavigationRail: boolean;
    isAccountsView: boolean;
    isBotView: boolean;
    isChatView: boolean;
    isFullScreen: boolean;
    isPrimarySidebarVisible: boolean;
    isSecondarySidebarVisible: boolean;
    primarySidebarWidth: number;
    secondarySidebarWidth: number;
}) {
    return (
        <div className="app-stage relative min-h-0">
            {hasNavigationRail && <NavigationRail />}
            {hasNavigationRail && isFullScreen && (
                <div
                    aria-hidden="true"
                    className="navigation-rail-logo-cap pointer-events-none absolute top-0 left-0 z-30 flex h-9 w-12 items-center justify-center"
                >
                    <CaxriLogo />
                </div>
            )}
            <ChatWorkspaceStage
                hasNavigationRail={hasNavigationRail}
                isChatView={isChatView}
                isPrimarySidebarVisible={isPrimarySidebarVisible}
                isSecondarySidebarVisible={isSecondarySidebarVisible}
                primarySidebarWidth={primarySidebarWidth}
                secondarySidebarWidth={secondarySidebarWidth}
            />
            {hasBotView && (
                <CaxriBotView hasNavigationRail={hasNavigationRail} isActive={isBotView} />
            )}
            {hasAccountsView && (
                <AccountsView hasNavigationRail={hasNavigationRail} isActive={isAccountsView} />
            )}
            {/*
             * Full-page Settings view: sits over the stage from `x = 0` so its own 36px title bar spans
             * the traffic-light inset and its body clears the 48px Navigation Rail without leaving the
             * Primary Side Bar visible beside `SettingsSidebar`.
             */}
            <SettingsPageHost hasNavigationRail={hasNavigationRail} />
        </div>
    );
}

export function App() {
    const isAttached = useWorkbenchStore((state) => state.bootstrap !== undefined);
    const isPrimaryWindow = useIsPrimaryWindow();
    const primarySidebarWidth = useChromeLayoutStore((state) => state.primarySidebarWidth);
    const secondarySidebarWidth = useChromeLayoutStore((state) => state.secondarySidebarWidth);
    const isPrimarySidebarVisible = useChromeLayoutStore(isPrimarySidebarShown);
    const isZenMode = useChromeLayoutStore((state) => state.zenMode);
    const isFullScreen = useIsFullScreen();
    const isSecondarySidebarVisible = useIsSecondarySidebarShown();
    const activeView = useNavigationViewStore((state) => state.activeView);
    const isSettingsPageOpen = useDialogStore((state) => state.settingsPageOpen);
    const hasNavigationRail = isPrimaryWindow && !isZenMode;
    const hasBotView = isPrimaryWindow;
    const hasAccountsView = isPrimaryWindow;
    const isBotView = hasBotView && activeView === 'bot' && !isSettingsPageOpen;
    const isAccountsView = hasAccountsView && activeView === 'accounts' && !isSettingsPageOpen;
    const isChatView = !isSettingsPageOpen && !isBotView && !isAccountsView;

    useEffect(() => subscribeEnvironment(), []);
    useEffect(() => subscribeHostPreferences(), []);
    useEffect(() => subscribeWorkbenchEnvironments(), []);
    useEffect(() => subscribeFileWatchLimitAlerts(), []);
    useRuntimeAttachment();
    useStartupLoaderRemoval(isAttached);
    useEnvironmentTabOpener();
    useRuntimeQueryInvalidation();
    useEffect(() => subscribeAgentChatPatches(queryClient), []);
    useEffect(() => subscribeClaudeWindowsDefaultNotice(), []);
    useEffect(() => {
        if (isAttached) void offerQuitStoppedRestore();
    }, [isAttached]);
    useEffect(() => startViewEventBridge(), []);
    useEffect(() => subscribeHeldMessageQueue(), []);
    useEffect(() => subscribeShareRequests(), []);
    useEffect(() => subscribeUnsavedEditorRequests(), []);
    useEffect(() => subscribeDocumentSaveFailureCleanup(), []);
    useEffect(() => subscribeEditorBackups(), []);
    useEffect(() => registerPickerFallbackFocus(activeWorkbenchFocusElement), []);
    useSessionMruSwitcherLifecycle();
    useFreshChatDiscardOnLeave();
    useCommandShortcuts();
    useExternalDocumentSync();
    useChromeViewportClamp(hasNavigationRail ? NAVIGATION_RAIL_WIDTH : 0);
    useStatusOnNewPullRequest();
    useWorkbenchAppearance();
    useTranslucentSidebar();
    useWindowZoomFactor();
    useZenModeLifecycle();
    useEffect(() => {
        if (!isAttached) return;
        return scheduleCodeEditorPreload();
    }, [isAttached]);
    /**
     * Only the committed width reaches the DOM through React; a drag in progress writes the same custom property
     * directly (see `PanelDivider`), so this effect never fires mid-gesture.
     */
    useEffect(() => {
        document.documentElement.style.setProperty(
            '--primary-sidebar-width',
            `${primarySidebarWidth}px`,
        );
    }, [primarySidebarWidth]);
    useEffect(() => {
        document.documentElement.style.setProperty(
            '--secondary-sidebar-width',
            `${secondarySidebarWidth}px`,
        );
    }, [secondarySidebarWidth]);

    /**
     * Rendered at the same position in both branches so an OpenSSH prompt being answered keeps its state when the
     * Server attaches underneath it; see `SshHostLayer`.
     */
    const sshHostLayer = <SshHostLayer />;
    const sessionEffects = <SessionEffects isAttached={isAttached} />;
    if (!isAttached)
        return (
            <>
                <LoadingScreen />
                {sshHostLayer}
                {sessionEffects}
            </>
        );

    return (
        <>
            <TooltipProvider>
                <HoverCardProvider>
                    <main
                        className={appShellClassName({
                            hasNavigationRail,
                            isChatView,
                            isFullScreen,
                            isPrimarySidebarVisible,
                            isZenMode,
                        })}
                    >
                        {!isPrimarySidebarVisible && !hasNavigationRail && !isFullScreen && (
                            <div
                                aria-hidden="true"
                                className={cn(
                                    'collapsed-primary-sidebar-titlebar fixed top-0 left-0 z-20 h-9 [-webkit-app-region:drag]',
                                    isZenMode ? 'right-0' : 'w-(--traffic-light-clearance)',
                                )}
                            />
                        )}
                        <AppStage
                            hasAccountsView={hasAccountsView}
                            hasBotView={hasBotView}
                            hasNavigationRail={hasNavigationRail}
                            isAccountsView={isAccountsView}
                            isBotView={isBotView}
                            isChatView={isChatView}
                            isFullScreen={isFullScreen}
                            isPrimarySidebarVisible={isPrimarySidebarVisible}
                            isSecondarySidebarVisible={isSecondarySidebarVisible}
                            primarySidebarWidth={primarySidebarWidth}
                            secondarySidebarWidth={secondarySidebarWidth}
                        />
                        {isZenMode ? <ZenExitButton /> : <StatusBar />}
                        <CreateSessionDialog />
                        <CreateSessionResumeBanner />
                        <ArchivedSessionsDialog />
                        <BotHandoverDialog isFromWorkbench={!isBotView} />
                        <BotClearDataDialog />
                        <SessionSearchDialog />
                        <KeyboardShortcutsDialog />
                        <UpdateDialog />
                        <CommandPalette />
                        <ShareToSessionDialog />
                        <ProjectSearchDialog />
                        <AgentActionsDialog />
                        <PathBrowserDialog />
                        <BugReportDialog />
                        <ProjectIconDialog />
                        <AgentMessageApprovalDialog />
                        <SessionMruSwitcher />
                        <WorkbenchRootPrompt />
                        <ConnectSshHostDialog />
                        <SshHostFolderPickerDialog />
                        <ProjectMachineDialog />
                        <ConfirmationDialog />
                        <AirplaneModeDialog />
                        <AgentChatWaitingPopup />
                        <SecretRequestCards />
                        <ToastOutlet />
                        <WindowZoomHud />
                        <ScreencastOverlay />
                        <PerformanceOverlay />
                    </main>
                </HoverCardProvider>
            </TooltipProvider>
            {sshHostLayer}
            {sessionEffects}
        </>
    );
}
