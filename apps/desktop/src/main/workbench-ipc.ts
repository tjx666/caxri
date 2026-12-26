import type {
    CaxriReply,
    RendererDiagnostic,
    StartupFrameDiagnostic,
    TerminalRendererDiagnostic,
} from '@caxri/protocol';
import {
    CAXRI_PROTOCOL_VERSION,
    CaxriError,
    isCallerHandledFailure,
    isRendererErrorKind,
    methodFromEnvelope,
    RENDERER_DIAGNOSTIC_CHANNEL,
    RENDERER_ERROR_CHANNELS,
    rendererDiagnosticSchema,
    requestIdFromEnvelope,
    toWireError,
} from '@caxri/protocol';
import type { EventLoopStallSummary, StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';
import type { BrowserWindow, WebContents } from 'electron';
import { ipcMain } from 'electron';

import type { createElectronIpcCommandAdapter } from './ipc-command-adapter';
import { RendererJankLogGate } from './renderer-diagnostics/renderer-jank-log';
import {
    workbenchComposedReadLogFields,
    workbenchComposedReadLogLevel,
} from './renderer-diagnostics/workbench-composed-read-log';
import { runInRequestWindow } from './request-window';
import { PRIMARY_WINDOW_KEY, runInRequestWindowKey } from './window-presence-registry';

/**
 * Failure codes that typically originate from ordinary Renderer-side user input (e.g. an unresolved path while the user
 * is still typing in the path browser) rather than a Caxri defect. These still need to be logged for diagnosability,
 * but at `warn` instead of `error` so expected input mistakes stop paging as production error beacons.
 */
const CALLER_SIDE_WARN_CODES = new Set<string>(['NOT_FOUND', 'VALIDATION']);

/**
 * Log level for one failed Renderer request. `UNAVAILABLE` is the code the connection answers with while it is between
 * attachments, so during recovery it describes an expected, self-healing window rather than a defect: waking the
 * machine drops the socket for a few hundred milliseconds and every request in flight fails until the reconnect loop
 * finishes. Outside recovery the same code is a genuine outage (a stopped Agent, an expired Workbench authority) and
 * keeps `error`.
 */
function requestFailureLevel(code: string, isRecovering: boolean): 'error' | 'warn' {
    if (CALLER_SIDE_WARN_CODES.has(code) || isCallerHandledFailure(code)) return 'warn';
    return code === 'UNAVAILABLE' && isRecovering ? 'warn' : 'error';
}

export interface WorkbenchIpcOptions {
    /**
     * Whether the Desktop↔Server connection is currently between attachments with recovery still owned by the reconnect
     * loop; see `DesktopServerConnection.isRecovering`.
     */
    isRecovering(): boolean;
    isQuitting(): boolean;
    logger(): StructuredLogger | undefined;
    onRendererDiagnostic?(diagnostic: TerminalRendererDiagnostic, window: RendererWindow): void;
    /**
     * Main's own event-loop gaps, stamped onto the Renderer diagnostics whose cause may sit outside the Renderer. The
     * Renderer cannot measure this itself, and a reader joining two logs by timestamp gets no answer when the record
     * that matters was rate limited or rotated away.
     */
    readEventLoopStalls?(): EventLoopStallSummary | undefined;
    onEventsReady?(sender: WebContents): void;
    onStartupFrame?(diagnostic: StartupFrameDiagnostic, sender: WebContents): void;
    /**
     * Whether a sender is one of the local Workbench windows (the primary window or a tear-off window). Trust follows
     * the live registry, so a closed tear-off window's queued IPC is refused.
     */
    isWorkbenchSender(sender: WebContents): boolean;
    /**
     * Finds the companion Renderer a sender belongs to: an optional window (Caxri Bot, the Benchmark window) that
     * shares the Workbench preload and Main's single Desktop↔Server connection. Each is trusted only for the requests
     * its own policy admits. Caxri Bot mounts the same Terminal pane, so a companion's Terminal diagnostics
     * (`TERMINAL_DIAGNOSTIC_KINDS`) are accepted and tagged with its `rendererWindow`; startup-frame, editor,
     * performance, and Workbench readiness diagnostics stay bound to the main window.
     */
    companion?(sender: WebContents): CompanionRendererPolicy | undefined;
    /**
     * Finds the connected SSH Host a primary Workbench request names with its `environmentId`. Each SSH Host has its
     * own Server connection, so such a request uses that environment's transport and never reaches the local Server; an
     * unknown or disconnected id is refused rather than sent to the local Server.
     */
    sshHost?(environmentId: string): SshHostRendererRoute | undefined;
    transport: ReturnType<typeof createElectronIpcCommandAdapter>;
    /**
     * The window key of a Workbench sender, which Main injects into the requests that act for a window. A Renderer
     * never names its own window.
     */
    windowKey?(sender: WebContents): string | undefined;
}

export interface SshHostRendererRoute {
    isRecovering(): boolean;
    onEventsReady(): void;
    transport: ReturnType<typeof createElectronIpcCommandAdapter>;
    /**
     * The key the Workbench window acts under on this SSH Host's Server.
     */
    windowKey: string;
    window(): BrowserWindow | undefined;
}

/**
 * Why a request naming an environment was refused, logged as a closed `reason` field.
 */
type EnvironmentRouteRefusal = 'invalid-id' | 'not-connected' | 'not-primary-window';

/**
 * Reads the optional `environmentId` the preload passes beside a request. Only a string of a sane length names an
 * environment; anything else is a malformed request.
 */
function parseEnvironmentId(raw: unknown): string | undefined | null {
    if (raw === undefined || raw === null) return undefined;
    return typeof raw === 'string' && raw.length > 0 && raw.length <= 1024 ? raw : null;
}

/**
 * Which window a Renderer diagnostic came from, logged as the closed `window` field so a Terminal failure in the Agent
 * Caxri Bot's window is told apart from one in the Workbench.
 */
export type RendererWindow = 'benchmark' | 'bot' | 'workbench';

/**
 * The diagnostics the Terminal pane emits, which both windows mount. Every other kind describes the Workbench itself
 * (its startup frame, editor Workers, performance scenarios) and is accepted only from the main window.
 */
const TERMINAL_DIAGNOSTIC_KINDS: ReadonlySet<RendererDiagnostic['kind']> = new Set([
    'gpu-incident-budget',
    'terminal-osc52-clipboard-write-failure',
    'terminal-renderer',
    'terminal-resize-burst',
]);

export interface CompanionRendererPolicy {
    /**
     * Tags this window's diagnostics and failures.
     */
    readonly rendererWindow: 'benchmark' | 'bot';
    renderer(): WebContents | undefined;
    /**
     * The window a Main method presents native UI over for this companion's requests, such as its context menu.
     */
    window(): BrowserWindow | undefined;
    /**
     * Throws a classified `CaxriError` when the companion may not send this request envelope.
     */
    admit(raw: unknown): void;
    /**
     * Observes a successful reply so the policy can learn identities it later admits (for example its Terminal).
     */
    observeReply?(raw: unknown, reply: CaxriReply): void;
    onEventsReady(): void;
    onRendererError(kind: 'page-exception' | 'unhandled-rejection'): void;
}

/**
 * Installs the authenticated Electron transport without leaking Electron into the protocol.
 */
export function installWorkbenchIpc(options: WorkbenchIpcOptions): void {
    function senderRole(sender: WebContents): 'companion' | 'workbench' | undefined {
        if (options.isWorkbenchSender(sender)) return 'workbench';
        if (options.companion?.(sender)) return 'companion';
        return undefined;
    }

    function assertSender(sender: WebContents): 'companion' | 'workbench' {
        const role = senderRole(sender);
        if (!role) throw new CaxriError('PATH_DENIED', 'Untrusted IPC sender');
        return role;
    }

    function refuseRoute(reason: EnvironmentRouteRefusal): never {
        options.logger()?.write('warn', logEventCatalog.ipc.environmentRouteRefused, {
            fields: { reason },
        });
        throw new CaxriError(
            'UNAVAILABLE',
            reason === 'not-connected' ? 'The SSH Host is not connected' : 'Invalid environment',
        );
    }

    /**
     * The SSH Host route a request names, or `undefined` for the local Server. Only the primary Workbench window shows
     * SSH Hosts' Sessions, so a companion or tear-off window naming one is refused, as is an unknown id: it never falls
     * back to the local Server, where a matching path would be acted on in the wrong place.
     */
    function environmentRoute(
        sender: WebContents,
        role: 'companion' | 'workbench',
        rawEnvironmentId: unknown,
    ): SshHostRendererRoute | undefined {
        const environmentId = parseEnvironmentId(rawEnvironmentId);
        if (environmentId === undefined) return undefined;
        if (environmentId === null) return refuseRoute('invalid-id');
        if (role !== 'workbench' || options.windowKey?.(sender) !== PRIMARY_WINDOW_KEY)
            return refuseRoute('not-primary-window');
        return options.sshHost?.(environmentId) ?? refuseRoute('not-connected');
    }

    ipcMain.on(RENDERER_ERROR_CHANNELS.workbench, (event, rawKind: unknown) => {
        if (!isRendererErrorKind(rawKind)) return;
        const companion = options.companion?.(event.sender);
        if (companion) {
            companion.onRendererError(rawKind);
            return;
        }
        if (!options.isWorkbenchSender(event.sender)) return;
        options
            .logger()
            ?.write(
                'error',
                rawKind === 'page-exception'
                    ? logEventCatalog.renderer.pageException
                    : logEventCatalog.renderer.unhandledRejection,
                {
                    fields: {
                        code:
                            rawKind === 'page-exception' ? 'PAGE_EXCEPTION' : 'UNHANDLED_REJECTION',
                    },
                },
            );
    });
    const jankGate = new RendererJankLogGate();
    ipcMain.on(RENDERER_DIAGNOSTIC_CHANNEL, (event, rawDiagnostic: unknown) => {
        const role = senderRole(event.sender);
        if (!role) return;
        const parsed = rendererDiagnosticSchema.safeParse(rawDiagnostic);
        if (!parsed.success) return;
        const diagnostic = parsed.data;
        if (role === 'companion' && !TERMINAL_DIAGNOSTIC_KINDS.has(diagnostic.kind)) return;
        const rendererWindow: RendererWindow =
            role === 'companion'
                ? (options.companion?.(event.sender)?.rendererWindow ?? 'bot')
                : role;
        if (diagnostic.kind === 'terminal-renderer') {
            options.onRendererDiagnostic?.(diagnostic, rendererWindow);
            return;
        }
        if (diagnostic.kind === 'startup-frame') {
            options.onStartupFrame?.(diagnostic, event.sender);
            return;
        }
        if (diagnostic.kind === 'gpu-incident-budget') {
            options
                .logger()
                ?.write(
                    diagnostic.transition === 'pinned' ? 'warn' : 'info',
                    logEventCatalog.gpu.sessionBudget,
                    {
                        correlationId: diagnostic.correlationId,
                        fields: {
                            code: 'GPU_SESSION_BUDGET',
                            diagnosticId: diagnostic.diagnosticId,
                            transition: diagnostic.transition,
                            cause: diagnostic.cause,
                            incidentCount: diagnostic.incidentCount,
                            contextLossEpisodeCount: diagnostic.contextLossEpisodeCount,
                            threshold: diagnostic.threshold,
                            preference: diagnostic.preference,
                            window: rendererWindow,
                        },
                    },
                );
            return;
        }
        if (diagnostic.kind === 'editor-worker-stall') {
            const mainLoop = options.readEventLoopStalls?.();
            options
                .logger()
                ?.write(
                    diagnostic.outcome === 'timeout' ? 'warn' : 'info',
                    logEventCatalog.renderer.editorWorkerStall,
                    {
                        fields: {
                            code: 'EDITOR_WORKER_STALL',
                            diagnosticId: diagnostic.diagnosticId,
                            surface: diagnostic.surface,
                            outcome: diagnostic.outcome,
                            waitMs: diagnostic.waitMs,
                            workerRoundTrip: diagnostic.workerRoundTrip,
                            workerRoundTripMs: diagnostic.workerRoundTripMs,
                            workerBroadcast: diagnostic.workerBroadcast,
                            documentVisible: diagnostic.documentVisible,
                            navigationType: diagnostic.navigationType,
                            pageAgeMs: diagnostic.pageAgeMs,
                            originalLineCount: diagnostic.originalLineCount,
                            modifiedLineCount: diagnostic.modifiedLineCount,
                            identicalModels: diagnostic.identicalModels,
                            diffOpenCount: diagnostic.diffOpenCount,
                            stallCount: diagnostic.stallCount,
                            editorWorkersCreated: diagnostic.editorWorkersCreated,
                            editorWorkersStarted: diagnostic.editorWorkersStarted,
                            editorWorkersStartupStalled: diagnostic.editorWorkersStartupStalled,
                            editorWorkersStartupStalledNow:
                                diagnostic.editorWorkersStartupStalledNow,
                            // Main-side context, not Renderer-reported: Worker creation, its `file://` script load out
                            // of `app.asar`, and `BroadcastChannel` brokering all run through this process, so a
                            // blocked Main loop is the leading explanation for a Worker that exists and never runs.
                            mainEventLoopBlockCount: mainLoop?.blockCount ?? null,
                            mainEventLoopLongestBlockMs: mainLoop?.longestBlockMs ?? null,
                            mainEventLoopMsSinceLastBlock: mainLoop?.msSinceLastBlock ?? null,
                            mainEventLoopSuspensionCount: mainLoop?.suspensionCount ?? null,
                        },
                    },
                );
            return;
        }
        if (diagnostic.kind === 'workbench-composed-read') {
            options
                .logger()
                ?.write(
                    workbenchComposedReadLogLevel(diagnostic),
                    logEventCatalog.renderer.workbenchComposedRead,
                    { fields: workbenchComposedReadLogFields(diagnostic, rendererWindow) },
                );
            return;
        }
        if (diagnostic.kind === 'terminal-resize-burst') {
            options.logger()?.write('info', logEventCatalog.renderer.terminalResizeBurst, {
                fields: {
                    code: 'TERMINAL_RESIZE_BURST',
                    diagnosticId: diagnostic.diagnosticId,
                    terminalId: diagnostic.terminalId,
                    side: diagnostic.side,
                    sampleCount: diagnostic.sampleCount,
                    changeCount: diagnostic.changeCount,
                    startCols: diagnostic.startCols,
                    startRows: diagnostic.startRows,
                    minCols: diagnostic.minCols,
                    minRows: diagnostic.minRows,
                    maxCols: diagnostic.maxCols,
                    maxRows: diagnostic.maxRows,
                    finalCols: diagnostic.finalCols,
                    finalRows: diagnostic.finalRows,
                    durationMs: diagnostic.durationMs,
                    flushReason: diagnostic.flushReason,
                    truncated: diagnostic.truncated,
                    localAppliedCount: diagnostic.localAppliedCount,
                    requestCount: diagnostic.requestCount,
                    window: rendererWindow,
                },
            });
            return;
        }
        if (diagnostic.kind === 'terminal-osc52-clipboard-write-failure') {
            options
                .logger()
                ?.write('warn', logEventCatalog.renderer.terminalOsc52ClipboardWriteFailed, {
                    fields: {
                        code: 'TERMINAL_OSC52_CLIPBOARD_WRITE_FAILED',
                        diagnosticId: diagnostic.diagnosticId,
                        terminalId: diagnostic.terminalId,
                        errorCategory: diagnostic.errorCategory,
                        clipboardWritePermission: diagnostic.clipboardWritePermission,
                        documentVisible: diagnostic.documentVisible,
                        documentFocused: diagnostic.documentFocused,
                        secureContext: diagnostic.secureContext,
                        terminalFocused: diagnostic.terminalFocused,
                        userActivationActive: diagnostic.userActivationActive,
                        userActivationHasBeenActive: diagnostic.userActivationHasBeenActive,
                        window: rendererWindow,
                    },
                });
            return;
        }
        if (diagnostic.kind === 'renderer-jank') {
            for (const record of jankGate.admit(diagnostic, rendererWindow))
                options
                    .logger()
                    ?.write(record.level, logEventCatalog.renderer.jank, { fields: record.fields });
            return;
        }
        const {
            react,
            requests,
            longAnimationFrames,
            interactions,
            frames,
            capabilities,
            terminals,
        } = diagnostic;
        options.logger()?.write('info', logEventCatalog.renderer.performanceScenario, {
            correlationId: diagnostic.scenarioId,
            durationMs: diagnostic.durationMs,
            fields: {
                code: 'RENDERER_PERFORMANCE_SCENARIO',
                diagnosticId: diagnostic.diagnosticId,
                entry: diagnostic.entry,
                action: diagnostic.action,
                buildMode: diagnostic.buildMode,
                documentVisible: diagnostic.documentVisible,
                documentFocused: diagnostic.documentFocused,
                visibilityInterrupted: diagnostic.visibilityInterrupted,
                focusInterrupted: diagnostic.focusInterrupted,
                longAnimationFrameCapability: capabilities.longAnimationFrame,
                eventTimingCapability: capabilities.eventTiming,
                reactProfilerCapability: capabilities.reactProfiler,
                reactCommitCount: react.commitCount,
                reactProfiledRenderCount: react.profiledRenderCount,
                reactMountRenderCount: react.mountRenderCount,
                reactUpdateRenderCount: react.updateRenderCount,
                reactNestedUpdateRenderCount: react.nestedUpdateRenderCount,
                reactActualDurationP50Ms: react.actualDurationP50Ms,
                reactActualDurationP95Ms: react.actualDurationP95Ms,
                reactActualDurationMaxMs: react.actualDurationMaxMs,
                reactBaseDurationMaxMs: react.baseDurationMaxMs,
                reactPrimarySidebarRenderCount:
                    react.surfaces['primary-sidebar'].profiledRenderCount,
                reactPrimarySidebarActualDurationP50Ms:
                    react.surfaces['primary-sidebar'].actualDurationP50Ms,
                reactPrimarySidebarActualDurationP95Ms:
                    react.surfaces['primary-sidebar'].actualDurationP95Ms,
                reactPrimarySidebarActualDurationMaxMs:
                    react.surfaces['primary-sidebar'].actualDurationMaxMs,
                reactPrimarySidebarActualDurationTotalMs:
                    react.surfaces['primary-sidebar'].actualDurationTotalMs,
                reactPrimarySidebarBaseDurationMaxMs:
                    react.surfaces['primary-sidebar'].baseDurationMaxMs,
                reactWorkbenchRenderCount: react.surfaces.workbench.profiledRenderCount,
                reactWorkbenchActualDurationP50Ms: react.surfaces.workbench.actualDurationP50Ms,
                reactWorkbenchActualDurationP95Ms: react.surfaces.workbench.actualDurationP95Ms,
                reactWorkbenchActualDurationMaxMs: react.surfaces.workbench.actualDurationMaxMs,
                reactWorkbenchActualDurationTotalMs: react.surfaces.workbench.actualDurationTotalMs,
                reactWorkbenchBaseDurationMaxMs: react.surfaces.workbench.baseDurationMaxMs,
                reactSecondarySidebarRenderCount:
                    react.surfaces['secondary-sidebar'].profiledRenderCount,
                reactSecondarySidebarActualDurationP50Ms:
                    react.surfaces['secondary-sidebar'].actualDurationP50Ms,
                reactSecondarySidebarActualDurationP95Ms:
                    react.surfaces['secondary-sidebar'].actualDurationP95Ms,
                reactSecondarySidebarActualDurationMaxMs:
                    react.surfaces['secondary-sidebar'].actualDurationMaxMs,
                reactSecondarySidebarActualDurationTotalMs:
                    react.surfaces['secondary-sidebar'].actualDurationTotalMs,
                reactSecondarySidebarBaseDurationMaxMs:
                    react.surfaces['secondary-sidebar'].baseDurationMaxMs,
                sessionSelectRequestCount: requests.sessionSelect.count,
                sessionSelectRequestTotalDurationMs: requests.sessionSelect.totalDurationMs,
                sessionSelectRequestMaxDurationMs: requests.sessionSelect.maxDurationMs,
                appBootstrapRequestCount: requests.appBootstrap.count,
                appBootstrapRequestTotalDurationMs: requests.appBootstrap.totalDurationMs,
                appBootstrapRequestMaxDurationMs: requests.appBootstrap.maxDurationMs,
                /**
                 * The keep-alive's own receipt: `terminalReusedCount` beside a non-zero `terminalXtermCreateCount` is a
                 * switch that rebuilt Terminals it was supposed to keep, which no aggregate duration can reveal.
                 */
                terminalAttachedCount: terminals.attachedCount,
                terminalReusedCount: terminals.reusedCount,
                terminalSnapshotReplayCount: terminals.stages.snapshotReplay.count,
                terminalSnapshotReplayTotalDurationMs:
                    terminals.stages.snapshotReplay.totalDurationMs,
                terminalSnapshotReplayMaxDurationMs: terminals.stages.snapshotReplay.maxDurationMs,
                terminalWebglAttachCount: terminals.stages.webglAttach.count,
                terminalWebglAttachTotalDurationMs: terminals.stages.webglAttach.totalDurationMs,
                terminalWebglAttachMaxDurationMs: terminals.stages.webglAttach.maxDurationMs,
                terminalXtermCreateCount: terminals.stages.xtermCreate.count,
                terminalXtermCreateTotalDurationMs: terminals.stages.xtermCreate.totalDurationMs,
                terminalXtermCreateMaxDurationMs: terminals.stages.xtermCreate.maxDurationMs,
                longAnimationFrameCount: longAnimationFrames.count,
                longAnimationFrameTotalDurationMs: longAnimationFrames.totalDurationMs,
                longAnimationFrameMaxDurationMs: longAnimationFrames.maxDurationMs,
                longAnimationFrameTotalBlockingDurationMs:
                    longAnimationFrames.totalBlockingDurationMs,
                longAnimationFrameMaxBlockingDurationMs: longAnimationFrames.maxBlockingDurationMs,
                longAnimationFrameMaxStyleAndLayoutDurationMs:
                    longAnimationFrames.maxStyleAndLayoutDurationMs,
                interactionCount: interactions.count,
                interactionMaxDurationMs: interactions.maxDurationMs,
                interactionMaxInputDelayMs: interactions.maxInputDelayMs,
                interactionMaxProcessingDurationMs: interactions.maxProcessingDurationMs,
                interactionMaxPresentationDelayMs: interactions.maxPresentationDelayMs,
                frameSampleCount: frames.sampleCount,
                frameEstimatedRefreshIntervalMs: frames.estimatedRefreshIntervalMs,
                frameIntervalP50Ms: frames.intervalP50Ms,
                frameIntervalP95Ms: frames.intervalP95Ms,
                frameMaxIntervalMs: frames.maxIntervalMs,
                estimatedMissedFrameCount: frames.missedFrameCount,
                truncated: diagnostic.truncated,
            },
        });
    });
    ipcMain.on('caxri:renderer-events-ready', (event, environmentId: unknown) => {
        const role = senderRole(event.sender);
        if (!role) return;
        if (environmentId !== undefined && environmentId !== null) {
            try {
                environmentRoute(event.sender, role, environmentId)?.onEventsReady();
            } catch {
                // Logged by `refuseRoute`; a Host that disconnected meanwhile has no events to start.
            }
            return;
        }
        if (role === 'companion') {
            options.companion?.(event.sender)?.onEventsReady();
            return;
        }
        options.onEventsReady?.(event.sender);
    });
    ipcMain.handle(
        'caxri:request',
        async (event, raw: unknown, environmentId: unknown): Promise<CaxriReply> => {
            let isTrustedRenderer = false;
            let isRecovering = () => options.isRecovering();
            try {
                const role = assertSender(event.sender);
                const companion =
                    role === 'companion' ? options.companion?.(event.sender) : undefined;
                companion?.admit(raw);
                const remote = environmentRoute(event.sender, role, environmentId);
                if (remote) isRecovering = () => remote.isRecovering();
                isTrustedRenderer = true;
                /**
                 * Refuse queued Renderer work; explicit quit owns final Server I/O and shutdown.
                 *
                 * Classified as a cancellation rather than an outage because nothing is unavailable and there is
                 * nothing to retry: the window that issued the request is being torn down. `UNAVAILABLE` made the
                 * Renderer's failure funnel raise a real error notification over a closing window: a read still in
                 * flight when the user quits surfaced as "Unable to read directory: Application is quitting".
                 */
                if (options.isQuitting())
                    return {
                        protocolVersion: CAXRI_PROTOCOL_VERSION,
                        id: requestIdFromEnvelope(raw),
                        ok: false,
                        error: toWireError(new CaxriError('CANCELLED', 'Application is quitting')),
                    };
                const windowKey = remote ? remote.windowKey : options.windowKey?.(event.sender);
                const reply = await runInRequestWindowKey(windowKey, () =>
                    runInRequestWindow(companion ? companion.window() : remote?.window(), () =>
                        (remote?.transport ?? options.transport).dispatch(raw),
                    ),
                );
                if (companion && reply.ok) companion.observeReply?.(raw, reply);
                /**
                 * In-flight reads can outlive the window once quit closes the Server attachment; the consumer is gone.
                 */
                if (!reply.ok && reply.error.code !== 'CANCELLED' && !options.isQuitting())
                    options
                        .logger()
                        ?.write(
                            requestFailureLevel(reply.error.code, isRecovering()),
                            logEventCatalog.ipc.requestFailed,
                            {
                                correlationId: requestIdFromEnvelope(raw) ?? undefined,
                                fields: {
                                    code: reply.error.code,
                                    errorMessageLength: reply.error.message.length,
                                    method: methodFromEnvelope(raw),
                                },
                            },
                        );
                return reply;
            } catch (error) {
                /**
                 * Replying with a classified envelope keeps the code intact across the preload.
                 */
                const wire = toWireError(error);
                if (wire.code !== 'CANCELLED' && (!isTrustedRenderer || !options.isQuitting()))
                    options
                        .logger()
                        ?.write(
                            requestFailureLevel(wire.code, isRecovering()),
                            logEventCatalog.ipc.requestFailed,
                            {
                                correlationId: requestIdFromEnvelope(raw) ?? undefined,
                                fields: {
                                    code: wire.code,
                                    errorMessageLength: wire.message.length,
                                    method: methodFromEnvelope(raw),
                                },
                            },
                        );
                return {
                    protocolVersion: CAXRI_PROTOCOL_VERSION,
                    id: requestIdFromEnvelope(raw),
                    ok: false,
                    error: wire,
                };
            }
        },
    );
    ipcMain.handle('caxri:negotiate', (event, hello: unknown, environmentId: unknown) => {
        const role = assertSender(event.sender);
        const transport =
            environmentRoute(event.sender, role, environmentId)?.transport ?? options.transport;
        return transport.negotiate(hello);
    });
}
