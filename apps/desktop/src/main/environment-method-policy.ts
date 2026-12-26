import type { MainRequest } from '@caxri/protocol';
import { CaxriError } from '@caxri/protocol';

type DesktopMethod = MainRequest['method'];

/**
 * Which environments a request naming its target may reach with a Main-owned method. A Workbench request carries the
 * environment of the Session or Project it acts for (docs/adr/0022-multi-environment-window.md), and this table is
 * evaluated against that target for every request.
 *
 * - `any`: the method acts on this app (dialogs, menus, updates, URLs) or only on the request's own Server.
 * - `local-only`: the method reads or writes this machine's disk or OS on behalf of a path, or drives a window bound to
 *   the local Server. A request for an SSH Host must never reach it, because a remote path that happens to exist
 *   locally would be acted on in the wrong place.
 * - `remote-override`: both environments answer it, and the SSH Host's handler takes a remote-safe branch (for example
 *   creating a Project from a folder the remote Server listed, with no local folder grant).
 * - `ssh-only`: only an SSH Host has the state these methods act on.
 */
type EnvironmentMethodScope = 'any' | 'local-only' | 'remote-override' | 'ssh-only';

/**
 * Exhaustive per-method decision; adding a Main-owned method fails compilation until it is classified here. See
 * docs/adr/0014-ssh-remote-server.md.
 */
const environmentMethodScopes = {
    'agentChat.confirmRevertFiles': 'any',
    'agentChat.openPathReference': 'local-only',
    'caxriBot.open': 'local-only',
    'caxriBot.stop': 'local-only',
    'caxriBot.revealSession': 'local-only',
    'caxriBot.openSettings': 'local-only',
    'caxriBot.openFileLink': 'local-only',
    'caxriBot.clearData': 'local-only',
    /**
     * Benchmark runs on the local Server; an SSH Host window has no Benchmark window of its own.
     */
    'benchmark.open': 'local-only',
    /**
     * The share card goes to this Mac's clipboard or disk, which an SSH Host window has no access to.
     */
    'benchmark.shareImage.copy': 'local-only',
    'benchmark.shareImage.save': 'local-only',
    /**
     * Copied text lands on the clipboard of the Mac showing the window, whichever Server the window talks to.
     */
    'clipboard.write': 'any',
    /**
     * Like copied text, the image is already in the window and lands on the Mac showing it.
     */
    'clipboard.writeImage': 'any',
    /**
     * The paths name files on the Mac showing the window, which an SSH Host's Server cannot read.
     */
    'clipboard.readFilePaths': 'local-only',
    'bugReport.captureScreenshot': 'local-only',
    'bugReport.saveScreenshot': 'local-only',
    /**
     * The screenshot reaches the Agent through this Mac's clipboard, which a remote Agent CLI cannot read.
     */
    'bugReport.send': 'local-only',
    'mobile.device.revoke': 'any',
    'session.authorizeWorkbenchRoot': 'remote-override',
    'session.continueInWorktree': 'remote-override',
    /**
     * An SSH Host window's path browser identifies directories through its own Server and has no free mode, so it never
     * lists this Mac's disk.
     */
    'pathBrowser.start': 'remote-override',
    'pathBrowser.browse': 'remote-override',
    'pathBrowser.navigate': 'remote-override',
    'pathBrowser.open': 'remote-override',
    'pathBrowser.close': 'remote-override',
    'argv.get': 'any',
    'argv.update': 'any',
    'notifications.helperStatus': 'any',
    'notifications.sendTest': 'any',
    'notifications.openSystemSettings': 'any',
    'gpu.restartInSafeMode': 'any',
    'gpu.testInjectContextLoss': 'any',
    'shellCommand.install': 'local-only',
    'shellCommand.uninstall': 'local-only',
    'logs.reveal': 'any',
    'app.relaunch': 'local-only',
    'diagnostics.revealExport': 'local-only',
    'environment.get': 'any',
    'sshHost.hosts.list': 'any',
    'sshHost.connect': 'local-only',
    'sshHost.environments.list': 'local-only',
    'sshHost.disconnect': 'ssh-only',
    'sshHost.reconnect': 'ssh-only',
    'sshHost.retryNow': 'ssh-only',
    'sshHost.cancel': 'ssh-only',
    /**
     * Reveals this Mac's own SSH config, which the Connect to SSH Host picker reads in every window.
     */
    'sshHost.sshConfig.reveal': 'any',
    'sshHost.stopServer': 'ssh-only',
    'sshHost.askpass.reply': 'ssh-only',
    'sshHost.preferences.get': 'local-only',
    'sshHost.preferences.update': 'local-only',
    'sshHost.preferences.setShowHostNames': 'local-only',
    'contextMenu.show': 'any',
    'externalDocument.write': 'local-only',
    'externalDocument.read': 'local-only',
    'externalDocument.watch': 'local-only',
    'externalDocument.readAsset': 'local-only',
    'externalDocument.openLinked': 'local-only',
    'externalDocument.reveal': 'local-only',
    'externalDocument.openWithDefaultApp': 'local-only',
    'externalDocument.openInTerminal': 'local-only',
    /**
     * Serves files from this Mac's disk; an SSH Host's pages live on the remote machine.
     */
    'htmlPreview.url': 'local-only',
    /**
     * Reads immutable HTML card snapshots through the active environment's Server Core connection without touching
     * local paths, so both local and SSH Host Chats render cards safely.
     */
    'htmlPreview.chatRenderUrl': 'any',
    'editor.confirmDiscard': 'any',
    /**
     * Writes the local disk, which an SSH window's Session does not live on.
     */
    'editor.saveUntitled': 'local-only',
    'editor.unsavedReply': 'any',
    'links.favicon': 'any',
    'agentProviderStatus.read': 'any',
    'codexGlobalReset.read': 'any',
    'environmentMonitor.read': 'local-only',
    'environmentMonitor.checkNow': 'local-only',
    'environmentMonitor.useCurrentIp': 'local-only',
    'environmentMonitor.mihomoNodes': 'local-only',
    'links.preview': 'any',
    'external.open': 'any',
    'processExplorer.open': 'local-only',
    'performanceMonitor.window': 'local-only',
    'performanceMonitor.metrics': 'local-only',
    'dialog.selectDirectory': 'local-only',
    /**
     * The panel lists this Mac's disk, whose paths mean nothing to an Agent on the SSH Host; that window's `+` keeps
     * the file-only picker for its images instead.
     */
    'dialog.selectPaths': 'local-only',
    /**
     * Server Core writes the archive to the chosen path, which would be a path on the SSH Host.
     */
    'diagnostics.export': 'local-only',
    'updates.getState': 'any',
    'updates.check': 'any',
    'updates.acknowledge': 'any',
    'updates.download': 'any',
    'updates.cancel': 'any',
    'updates.open': 'any',
    'updates.install': 'any',
    'project.create': 'remote-override',
    'project.cancelCreate': 'remote-override',
    'project.delete': 'any',
    'session.confirmArchiveWorktree': 'any',
    'session.delete': 'any',
    'session.deleteMany': 'any',
    'terminal.openFileLink': 'remote-override',
    /**
     * Finder shows a path on this Mac; an SSH Host's link names a file on the remote machine.
     */
    'terminal.revealFileLink': 'local-only',
    /**
     * Electron's Trash API moves a local path, so an SSH Host window asks its Server to move the entry into the remote
     * host's own Trash instead.
     */
    'files.trash': 'remote-override',
    'git.discard': 'any',
    /**
     * Server Core imports a path the native picker chose on this Mac.
     */
    'theme.import': 'local-only',
    /**
     * Reads a file the user picks on this Mac and hands its text to the Renderer, which sends it to whichever Server
     * the window is connected to, so an SSH Host window can import too and no local path ever reaches a remote Server.
     */
    'delegationImport.pick': 'any',
    /**
     * Server Core writes and reads the file the native dialog chose on this Mac.
     */
    'projectTransfer.export': 'local-only',
    'projectTransfer.import': 'local-only',
    /**
     * Reads the calling window's own fullscreen state, so its title bar restores the right chrome after a reload.
     */
    'window.fullScreen.get': 'any',
    /**
     * Zen Mode enters and leaves full screen for the calling window only.
     */
    'window.fullScreen.set': 'any',
    'window.reportViewing': 'any',
    'window.reportSelectedMachine': 'local-only',
    /**
     * Tab tear-off exists only in the local Workbench; an SSH Host window is a single window.
     */
    'window.tearOffSession': 'local-only',
} as const satisfies Record<DesktopMethod, EnvironmentMethodScope>;

export type EnvironmentKind = 'local' | 'ssh';

export function isMethodAvailable(method: DesktopMethod, environment: EnvironmentKind): boolean {
    const scope: EnvironmentMethodScope = environmentMethodScopes[method];
    if (environment === 'local') return scope !== 'ssh-only';
    return scope !== 'local-only';
}

/**
 * Wraps a Main method handler so a request the environment may not make fails before any handler code runs.
 */
export function guardEnvironmentMethods(
    environment: EnvironmentKind,
    handler: (request: MainRequest) => Promise<unknown>,
): (request: MainRequest) => Promise<unknown> {
    return (request) => {
        if (!isMethodAvailable(request.method, environment))
            return Promise.reject(
                new CaxriError(
                    'UNAVAILABLE',
                    environment === 'ssh'
                        ? `${request.method} acts on this computer and is unavailable for an SSH Host`
                        : `${request.method} is only available for an SSH Host`,
                ),
            );
        return handler(request);
    };
}
