/**
 * Mobile gateway events of the structured-log registry (`logEventCatalog.mobileGateway` in `./logging.ts`): pairing,
 * connections, Session reads, Terminal resyncs, and update delivery to phones, with closed outcomes and no payloads.
 */
export const mobileGatewayLogEvents = {
    sessionReadSummary: 'mobile_gateway.session_read_summary',
    failure: 'mobile_gateway.failure',
    failureSummary: 'mobile_gateway.failure_summary',
    terminalResyncSummary: 'mobile_gateway.terminal_resync_summary',
    /**
     * A Host observer or lease release that failed when a phone's Terminal subscription closed or its observe failed,
     * with a closed `reason`; the Host may still hold an observer for that subscription.
     */
    terminalTeardownFailed: 'mobile_gateway.terminal_teardown_failed',
    /**
     * A computer status read that served the phone without one of its parts, with a closed `part` (`processTable` when
     * `ps` failed and only system figures were returned, `terminals` when Server Core's Terminal list failed and
     * Session load was left empty, `memory` when the platform memory reading failed and the coarse total-minus-free
     * figure was served) and the error class.
     */
    hostStatusSampleFailed: 'mobile_gateway.host_status_sample_failed',
    /**
     * One record per Android update download request, with a closed `outcome`, served bytes, and duration.
     */
    updateDownload: 'mobile_gateway.update_download',
    /**
     * One record per update-recovery exchange from a phone whose transport version no longer matches, with a closed
     * `outcome`.
     */
    updateRecovery: 'mobile_gateway.update_recovery',
    /**
     * A phone asked to preview a Session's local web server, with `listener` `started` or `reused`.
     */
    previewOpened: 'mobile_gateway.preview_opened',
    /**
     * One record per preview listener lifetime: its closed `reason` (`idle`, `cleared`, `evicted`), `durationMs`,
     * proxied `requests` and `upgrades`, `upstreamErrors`, and refused requests by closed cause. No URL or content.
     */
    previewClosed: 'mobile_gateway.preview_closed',
    /**
     * One record per poster frame Server Core drew for a video a Chat message cites, with a closed `outcome` (`drawn`,
     * `unsupported` when the platform has no QuickLook, `failed`, `timeout`) and `durationMs`. No path.
     */
    videoPoster: 'mobile_gateway.video_poster',
    /**
     * One record per phone video listener lifetime: its closed `reason` (`idle`, `cleared`), `durationMs`, served
     * `requests` (`rangeRequests` of them partial), `bytes`, `interrupted` streams, and refused requests by closed
     * cause. No path, URL, or content.
     */
    videoClosed: 'mobile_gateway.video_closed',
    /**
     * A paired phone's previous process ended abnormally, reported once when it next connects: a closed `reason`, the
     * `exitedAt` time, the app's `appVersion` and `buildNumber`, and for a Java crash its `exceptionClass`. No message,
     * stack, or content.
     */
    previousExit: 'mobile_gateway.previous_exit',
    /**
     * One content-free Session home update-banner lifecycle transition reported by a paired phone (`event`, `fromKind`,
     * `toKind`, `topCandidate`, connection and update state enums, integer dp layout and window bounds, `appVersion`,
     * `buildNumber`, and optional `androidApiLevel`). Never includes Session or Project names, paths, URLs, or text.
     */
    homeNotice: 'mobile_gateway.home_notice',
    /**
     * One record per action a CLI or Agent asked a phone to carry out: its `kind` (`openUrl`, `termuxExec`), a closed
     * `outcome` (`opened`, `exited`, `failed` with the phone's closed `reason`, or `no-listener`, `ambiguous-target`,
     * `disconnected`, `answer-timeout` when no answer came), and `durationMs`. Never the URL, the command, or its
     * output.
     */
    deviceAction: 'mobile_gateway.device_action',
    enabled: 'mobile_gateway.enabled',
    disabled: 'mobile_gateway.disabled',
    /**
     * The remembered mobile-access switch: `restored` or `restore-failed` when a Server start reopens the gateway,
     * `write-failed` when the owner's switch could not be saved for the next start.
     */
    accessPersistence: 'mobile_gateway.access_persistence',
    /**
     * A device paired with "All Projects" received newly added Projects, or its grant list filled up: closed `outcome`
     * (`granted`, `capped`, `failed`), the `granted` and `capped` Project counts across devices. Logged only when a
     * grant landed or the capped count changed, so it is not repeated on every Project change. Never Project ids or
     * titles.
     */
    allProjectsGrant: 'mobile_gateway.all_projects_grant',
    connectionEstablished: 'mobile_gateway.connection_established',
    /**
     * An established connection ended, with its `durationMs` and a closed `cause` (`peer-closed`, `peer-dropped`,
     * `heartbeat-idle`, `server-terminated` with `failureReason`, `revoked`, `gateway-disabled`). A `peer-closed`
     * record adds the numeric `closeCode` and, for a phone's private-range code, the decoded `clientReason`. Both this
     * and `connectionEstablished` carry the `route` (`lan` or `relay`) the phone reached the Server on.
     */
    connectionEnded: 'mobile_gateway.connection_ended',
    /**
     * The Server's outbound Relay registration changed state: `state` (`connecting`, `online`, `offline`, `stopped`)
     * with a closed `cause` (`started`, `registered`, `registration-rejected`, `registration-timeout`,
     * `closed-by-relay` with `relayReason`, `network-error`, `heartbeat-timeout`, `protocol-error`, `disabled`), the
     * reconnect `attempt`, the previous registration's `connectedMs`, and the URL `scheme`. Never the Relay address,
     * host key, grants, or tickets.
     */
    relayState: 'mobile_gateway.relay_state',
    /**
     * A phone reached the Server through the Relay but its dial-back failed, with a closed `reason` (`dial-failed`,
     * `accept-rejected`, `capacity`).
     */
    relayDialFailed: 'mobile_gateway.relay_dial_failed',
    pairingOutcome: 'mobile_gateway.pairing_outcome',
    pairingSummary: 'mobile_gateway.pairing_summary',
} as const;
