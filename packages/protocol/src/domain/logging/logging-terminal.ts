/**
 * Terminal events of the structured-log registry (`logEventCatalog.pty`, `terminal`, and `terminalHost` in
 * `../logging.ts`).
 */
export const ptyLogEvents = {
    attach: 'pty.attach',
    exitFinalizeFailed: 'pty.exit_finalize_failed',
    exited: 'pty.exited',
    firstInput: 'pty.first_input',
    lifecycleRetireFailed: 'pty.lifecycle_retire_failed',
    outputRecoveryCancelled: 'pty.output_recovery_cancelled',
    outputRecoveryCompleted: 'pty.output_recovery_completed',
    outputRecoveryEvaluateFailed: 'pty.output_recovery_evaluate_failed',
    outputRecoveryRateLimited: 'pty.output_recovery_rate_limited',
    outputRecoveryRearmTailFailed: 'pty.output_recovery_rearm_tail_failed',
    outputRecoveryTailFailed: 'pty.output_recovery_tail_failed',
    screenBackpressure: 'pty.screen_backpressure',
    shellIntegrationUnavailable: 'pty.shell_integration_unavailable',
    snapshotFailed: 'pty.snapshot_failed',
    spawnFailed: 'pty.spawn_failed',
    spawned: 'pty.spawned',
    resizeBurst: 'pty.resize_burst',
    throughput: 'pty.throughput',
    throughputSummary: 'pty.throughput_summary',
} as const;

export const terminalLogEvents = {
    humanSteer: 'terminal.human_steer',
    /**
     * Machine PTY use fell back below the alert share: `durationMs` of the episode, the `peakInUse`, the `limit`, and
     * the closed `reason` (`recovered`, or `stopped` when Server Core shut down mid-episode).
     */
    ptyAlertCleared: 'terminal.pty_alert_cleared',
    /**
     * Machine PTY use reached the alert share of the limit: `inUse`, `limit`, and the largest holders' PIDs and counts.
     */
    ptyAlertRaised: 'terminal.pty_alert_raised',
    ptySampleFailed: 'terminal.pty_sample_failed',
    resourceAlertCleared: 'terminal.resource_alert_cleared',
    resourceAlertRaised: 'terminal.resource_alert_raised',
    resourceSampleFailed: 'terminal.resource_sample_failed',
    /**
     * A Session cooled after running hot: `durationMs` of the episode, `peakCpuPercent`, and the closed `reason`
     * (`recovered`, or `stopped` when nothing of the Session runs any more).
     */
    sessionHeatCleared: 'terminal.session_heat_cleared',
    /**
     * A Session's process trees stayed above the heat line long enough to mark its sidebar row: `cpuPercent`.
     */
    sessionHeatRaised: 'terminal.session_heat_raised',
    /**
     * Securityd displayed a Keychain access dialog: whether a Caxri Session owns the requesting process (`attributed`)
     * and, when it does, the provider. Never the command or executable path.
     */
    keychainPromptShown: 'terminal.keychain_prompt_shown',
    /**
     * A Keychain dialog closed: the closed `outcome` (`allowed`, `alwaysAllowed`, `denied`, `exited` when the requester
     * died first, `expired`), `attributed`, and `durationMs`.
     */
    keychainPromptResolved: 'terminal.keychain_prompt_resolved',
    /**
     * The `log stream` that watches securityd ended or failed to start: the closed `reason`, the exit `code`, and the
     * `retryInMs` before the next start.
     */
    keychainWatchStopped: 'terminal.keychain_watch_stopped',
    /**
     * A browser open attributed from the `open` shim: `attributed`, `kind`, `provider`, `hasUserCode`, and when
     * `attributed` is `false` the closed `reason` (`unownedProcess`, `unknownSession`). Never the URL, host, user code,
     * command, or cwd.
     */
    browserAuthShown: 'terminal.browser_auth_shown',
    /**
     * A browser open marker cleared: `attributed`, `kind`, closed `outcome` (`exited`, `graceExpired`, `expired`,
     * `watched`, `replaced`), and `durationMs`. Never the URL, host, user code, command, or cwd.
     */
    browserAuthResolved: 'terminal.browser_auth_resolved',
    /**
     * The browser-open Unix socket receiver or shim setup failed: closed `reason` plus error metadata.
     */
    browserAuthServerFailed: 'terminal.browser_auth_server_failed',
    restoreCwdRejected: 'terminal.restore_cwd_rejected',
    restoreInterruptedFailed: 'terminal.restore_interrupted_failed',
    resumeSkipped: 'terminal.resume_skipped',
    /**
     * An Agent launch that resumed a parked Terminal: the closed park `reason` (`idle`, `observation`, `untouched`,
     * `archived`, `detached`, `requested`), the provider, and `suspendedForMs`. An Agent an earlier Server Core left
     * `suspended` or `detached` logs `reason: 'beforeRestart'` with `suspendedForMs: null`, since its park time was in
     * memory.
     */
    resumed: 'terminal.resumed',
    suspendFailed: 'terminal.suspend_failed',
    /**
     * One parked PTY: the closed `reason` (`idle`, `observation`, `untouched`, `archived`, `detached`, `requested`,
     * `terminated`) and the provider; the automatic `idle`/`observation`/`untouched` reasons also carry `idleMs` (time
     * since the Agent's last activity) and `backgroundMs` (time since its Session was left).
     */
    suspended: 'terminal.suspended',
    /**
     * One `terminal.switchSurface` request: the closed `outcome` (`switched`, `startedNew` for an Agent with no
     * conversation to carry over, `turnRunning`, `failed`), both surfaces, the provider, whether a running turn was
     * interrupted, and the duration.
     */
    surfaceSwitched: 'terminal.surface_switched',
} as const;

export const terminalHostLogEvents = {
    attachFailed: 'terminal_host.attach_failed',
    error: 'terminal_host.error',
    exited: 'terminal_host.exited',
    invalidMessage: 'terminal_host.invalid_message',
    ready: 'terminal_host.ready',
    requestFailed: 'terminal_host.request_failed',
    requestTimeout: 'terminal_host.request_timeout',
    shutdownFailed: 'terminal_host.shutdown_failed',
    started: 'terminal_host.started',
    stopped: 'terminal_host.stopped',
    uncaughtException: 'terminal_host.uncaught_exception',
    unhandledRejection: 'terminal_host.unhandled_rejection',
} as const;
