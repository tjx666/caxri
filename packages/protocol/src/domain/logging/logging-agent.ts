/**
 * Agent events of the structured-log registry (`logEventCatalog.agentChat`, `agent`, and the other `agent*` groups in
 * `../logging.ts`): Agent Chat processes and turns, Agent detection, delegation, dispatch, endpoints, Hooks, and
 * notifications.
 */
export const agentChatLogEvents = {
    /**
     * Provider process start outcome with a closed `outcome`/`reason` (`refused`/`capacity` when the Terminal limit
     * stopped the start), the resume mode, and the handshake duration. `failed` records also carry `provider`, closed
     * `phase`/`cause`, optional numeric `rpcCode`, and recorded phase timings (never provider error prose or paths). A
     * `ready` record keeps the starting request's trace and names the process's Agent Run in `context.agentRunId`,
     * which every later record of that process carries.
     */
    processStarted: 'agent_chat.process_started',
    /**
     * Provider process exit with the lifetime aggregates (turns, server requests, dropped frames, unknown methods) and
     * whether Caxri asked it to stop. Never carries stderr or protocol bodies.
     */
    processExited: 'agent_chat.process_exited',
    /**
     * An idle provider child process was recycled once before opening or retrying a model switch, with `provider`, a
     * closed `reason` (`ProcessRecycleReason`), and optional `commandCount` when opening commands omitted `/compact`.
     * Never carries command names, model IDs, or protocol bodies.
     */
    processRecycled: 'agent_chat.process_recycled',
    /**
     * One record per finished turn with its closed status, duration, `turnId`, and `startRequestId`: the request that
     * started the turn, or `null` when the queue or another non-request path did.
     */
    turnFinished: 'agent_chat.turn_finished',
    /**
     * An Agent Chat HTML card publish attempt with a closed `outcome` (`published`, `reused`, `rejected`), closed
     * `reason` on rejection, snapshot `byteSize`, and `hasSourcePath`. Never carries HTML content, titles, or paths.
     */
    htmlRenderPublished: 'agent_chat.html_render_published',
    /**
     * A provider request or response Caxri could not honor, with a closed `reason`.
     */
    protocolRejected: 'agent_chat.protocol_rejected',
    /**
     * A follow-up message queue transition with a closed `reason` (`queued`, `steered`, `dispatched`, `removed`,
     * `sentNow`, `paused`, `resumed`, `dispatchFailed`, `deliveryUnknown`) and the queue depth after it. Never carries
     * message text.
     */
    queueChanged: 'agent_chat.queue_changed',
    /**
     * A request that starts or steers a turn timed out and Caxri checked whether the provider recorded the input
     * anyway, with the request `method` and a closed `outcome` (`delivered`, `unknown`). Never carries message text.
     */
    deliveryChecked: 'agent_chat.delivery_checked',
    /**
     * Provider feedback shown in a Chat as a notice, with the provider notification's closed `source` (Codex `hook`,
     * `warning`, `configWarning`, `guardianWarning`, `deprecationNotice`, `modelRerouted`, `modelVerification`), and
     * when it applies the Hook's `hookEvent` and `hookStatus` and the reroute or verification `reason`. Never carries
     * the feedback text or a path.
     */
    providerNotice: 'agent_chat.provider_notice',
    /**
     * A subagent or background shell reached a final status, with its `kind`, closed `status`, and duration.
     */
    taskFinished: 'agent_chat.task_finished',
    /**
     * After the user stopped a subagent, whether Caxri told the main Agent so its wait ends, with a closed `outcome`
     * (`steered`, `notWaiting` when the turn was not waiting on subagents, `turnEnded` when the turn ended before the
     * note arrived, `failed`). Never carries message text.
     */
    taskStopNoticed: 'agent_chat.task_stop_noticed',
    /**
     * One "Edit from here" with a closed `outcome` (`rewound`, `refused`, `failed`, or `resendFailed` when the record
     * was rewound but the restart or the edited message's send failed), a closed `reason` for a refusal or capability
     * failure (`capability`, `turnRunning`, `notTurnStart`, `unknownMessage`, else null), the error `code` (null on
     * success), the provider, whether files were restored, the turns removed, and the duration through the restart and
     * the send. Never carries message text or paths.
     */
    rewound: 'agent_chat.rewound',
    /**
     * One "Fork from here" with a closed `outcome` (`forked`, `refused`, `failed`), the error `code` when it did not
     * fork, the provider, the turns the fork keeps, `skippedRecords` (the malformed transcript lines a provider that
     * reads its own record skipped, Claude Code only, else null), whether a failure left the provider's forked record
     * `orphaned` (written, but no Session opens it), and the duration through creating the new Session. Never carries
     * message text or paths.
     */
    forked: 'agent_chat.forked',
    /**
     * A fork succeeded but the provider could not release the forked conversation it also loaded (Codex
     * `thread/unsubscribe`), with a closed `reason` (`rejected`, `timedOut`, `stopped`).
     */
    forkReleaseFailed: 'agent_chat.fork_release_failed',
    /**
     * A global model, effort, or ultracode default written from Settings to the Agent's own config file (Claude Code's
     * `settings.json`, Codex's `config.toml`), with a closed `outcome` (`written`, `failed`), the provider, and the
     * comma-joined `keys` it changed. Never carries the values or the path.
     */
    defaultsWritten: 'agent_chat.defaults_written',
    /**
     * A Chat's model choice applied to its provider: its own choice when the provider starts (`trigger: 'start'`), or
     * the global default after the picker's reset (`trigger: 'reset'`), or the global default when a Chat with no
     * choice of its own starts on an Agent that ignores its config file's default (`trigger: 'default'`). Carries a
     * closed `outcome` (`applied`, `unchanged` when the provider already matched, `deferred` when the provider listed
     * no models so the choice waits for the next start, `failed`), the provider, the comma-joined `keys` it sent, and
     * the comma-joined `dropped` keys the provider no longer accepts (a retired model, an effort the model lost). Never
     * carries the values.
     */
    choiceApplied: 'agent_chat.choice_applied',
    /**
     * One side question (`/btw`) with a closed `outcome` (`answered`, `refused`, `failed`), a closed `reason` when it
     * was not answered (`unsupported`, `notRunning`, `timeout`, `empty`, `providerError`, else null), the provider, how
     * many earlier exchanges it carried (`historyLength`), and the duration. Never carries question or answer text.
     */
    sideQuestion: 'agent_chat.side_question',
    /**
     * One away recap decision for a Chat's latest reply (`ChatAwayRecap`), recorded once per reply: a closed `outcome`
     * (`generated`, `skipped`, `failed`), a closed `reason` when it was not generated (`brief_reply`, `cache_expired`,
     * `pull_request_merged` for a skip; `changed`, `notRunning`, `timeout`, `empty`, `providerError`, `usageGuard` for
     * a failure; else null), the provider, how long the user had been away since the reply (`awayMs`), the recap's
     * length in characters, and the duration. Never carries recap or conversation text.
     */
    awayRecap: 'agent_chat.away_recap',
    /**
     * One "Restore code to here" with a closed `outcome` (`restored`, `refused`, `failed`), a closed `reason` for a
     * refusal or capability failure (`capability`, `turnRunning`, `notTurnStart`, `unknownMessage`, else null), the
     * error `code` (null on success), the provider, the turns whose file changes were undone, and the duration. Never
     * carries message text or paths.
     */
    filesRestored: 'agent_chat.files_restored',
    /**
     * Automatic continuation of a Chat turn that failed on a transient network error (`ChatNetworkRetries`), with a
     * closed `outcome` (`scheduled`, `continued`, `cancelled`, `exhausted`, `failed`), a closed `reason` when
     * cancelled, the provider, the consecutive `attempt`, the `delayMs` scheduled, and the error `code` when delivery
     * failed. Never carries error text or conversation content.
     */
    networkRetry: 'agent_chat.network_retry',
    /**
     * Server Core's startup sweep of provider process groups a previous lifetime left behind (killed before it could
     * reap them): how many were `recorded`, how many it stopped (`reaped`), found already empty (`gone`), or refused
     * because the group ID now belongs to a different process group (`reused`), and the duration. Never carries paths
     * or commands.
     */
    staleGroupsReaped: 'agent_chat.stale_groups_reaped',
    /**
     * A Chat turn's end was held open because its prompt answered while a foreground command still ran (Antigravity),
     * with the count of `holdingCalls`. Pairs with `agent_chat.turn_hold_released`. Never carries the command.
     */
    turnHeld: 'agent_chat.turn_held',
    /**
     * A held turn ended, with the closed `reason` (`TurnHoldReleaseReason`) and how long it was held (`holdMs`). A long
     * `holdMs` with `call_finished` is a slow command; `stopped`, `process_ended`, or `superseded` mean the command
     * never reported its end.
     */
    turnHoldReleased: 'agent_chat.turn_hold_released',
    /**
     * An ACP Chat's `session/prompt` request answered: the turn, which `prompt` of it (0 for the message that started
     * it, then one per steered message), the closed `outcome` (`PromptAnswerOutcome`), the closed `stopReason`
     * (`PromptStopReason`), and how long the request took. A Chat working for a long time with its newest prompt never
     * answered means the agent left the turn open. Never carries message text.
     */
    promptAnswered: 'agent_chat.prompt_answered',
} as const;

export const agentLogEvents = {
    automaticNamingFinished: 'agent.automatic_naming_finished',
    hookTurnExpired: 'agent.hook_turn_expired',
    hookTurnInterrupted: 'agent.hook_turn_interrupted',
    integrationReconcileFailed: 'agent.integration_reconcile_failed',
    /**
     * Grant/revoke transition for the Session-scoped "Always allow in this Session" permission auto-allow (issue
     * caxri#1295). Carries a closed `reason` enum (`'user' | 'agentRestart' | 'sessionDeleted'`) instead of a bare
     * boolean, per the diagnostics invariant that a state change must record why it happened.
     */
    permissionAutoAllowChanged: 'agent.permission_auto_allow_changed',
    /**
     * One entry per auto-allowed permission request. Never logs request content, only the Session/Terminal id, tool
     * name, and the running per-Session grant lifetime count.
     */
    permissionAutoAllowed: 'agent.permission_auto_allowed',
    /**
     * A read of one of Antigravity's private stores failed (so a conversation drops out of search, usage, or title
     * sync): the closed `site` (`AntigravityStoreReadSite`), the closed `reason` (`AntigravityStoreReadFailureReason`),
     * and `count`, how many times that pair failed since the site last read successfully. Written at the first failure
     * and at each doubling of the count. Never carries a path, an error message, or store content.
     */
    antigravityStoreReadFailed: 'agent.antigravity_store_read_failed',
    probe: 'agent.probe',
    /**
     * One record per user-requested Session title suggestion with a closed `reason` and duration. Never carries the
     * transcript, prompt, or generated title.
     */
    titleSuggestionFinished: 'agent.title_suggestion_finished',
    probeFailed: 'agent.probe_failed',
    processProbeFailed: 'agent.process_probe_failed',
    /**
     * One record when the exit watch of a manually started Agent ends (`ShellProcessProbe`), with a closed `reason`
     * (`agent_exited`, `availability_changed`, `replaced`, `terminal_ended`, `server_closing`), how many process-table
     * probes it ran and how many failed, its lifetime, and the probes' p95 and maximum duration. Never carries a
     * command, process list, or PID.
     */
    processWatchEnded: 'agent.process_watch_ended',
    sessionActivityChanged: 'agent.session_activity_changed',
} as const;

export const agentDelegationLogEvents = {
    admissionRejected: 'agent_delegation.admission_rejected',
    /**
     * A task was admitted. Carries how it targets its Session (`mode`: new, follow-up, resume, hand-over, or
     * `suspended_follow_up` for a follow-up resumed because its parent's Agent was suspended while idle; `newSession`),
     * whether Caxri Bot sent it, and the request's correlation ID, so a delegation can be traced back to the CLI call
     * that created it. `fields.relation` is how the Session was started (`delegated`, `handoff`, `consult`,
     * `independent`, or `none` for a Session with no creator relation: the owner's, or one Caxri Bot dispatched to),
     * which decides whether the task reports a result. Never the prompt.
     */
    requested: 'agent_delegation.requested',
    /**
     * A task's receipt `status` or `failure` changed: the delegation lifecycle as a sequence of state transitions, with
     * the previous status and the time since the task was created. A transition whose `failure` is `quota_exhausted` or
     * `rate_limited` also carries `fields.hasFailureResetsAt`, whether a reset time was known, so a missing countdown
     * can be told from a limit that never reported one. Receipt state only, never prompt or answer.
     */
    transitioned: 'agent_delegation.transitioned',
    /**
     * A completed task of a delegated or consulted Session changed the Session's stored result (the Delegated Sessions
     * feed). `fields.outcome` is `stored` (with `fields.summarySource`, `authored` or `excerpt`) or `no_summary` (the
     * answer had no text to summarize, so any earlier task's result was removed; `summarySource` is null), with
     * `durationMs` from the task's creation to its completion. Never the summary or the answer.
     */
    resultRecorded: 'agent_delegation.result_recorded',
    /**
     * The owner asked to retry a failed task now (`agent.delegation.retry`). `fields.mode` is `resume` or `fresh`,
     * `fields.failure` the failed task's failure, `fields.outcome` a closed enum (`started`: a new task was admitted,
     * `shared`: the same request again returned the task it started, or one of `refused_*`, the refusal reason), and
     * `fields.toProvider` the Agent a switched retry runs on (null otherwise), and `fields.chainDepth` how many retries
     * precede this one. IDs and enums only, never the prompt.
     */
    retryRequested: 'agent_delegation.retry_requested',
    /**
     * The delegating Agent was told its failed task was retried (once per retry). `fields.outcome` is `sent`,
     * `caller_gone`, `agent_not_running`, `rejected`, or `failed`; a delivery the Host refused after admitting it is
     * logged again as `rejected`. `fields.kind` is `retried` or `schedule_refused` (a scheduled retry that did not
     * run). IDs and enums only, never the notice text.
     */
    retryNotice: 'agent_delegation.retry_notice',
    /**
     * The Agent that delegated a task was, or was not, told that the task settled, asked it a question, or needs its
     * decision on a permission request. `fields.outcome` is a closed enum: `pending` (the notice is owed), `deferred`
     * (held back, with the `reason` that holds it; logged once per change of reason and counted, never per check),
     * `delivered`, `skipped`, `unknown` (written without proof it arrived; never sent again), or `failed` (the write
     * threw). `fields.reason` is `busy`, `waiter`, `acknowledged`, `draft`, `no_idle_proof`, `launch_changed`,
     * `caller_gone`, `external`, `handoff`, `independent`, `bot`, `retry_pending`, `paused`, or `resolved` (the
     * question was answered or the request decided or shown to the user first); `fields.kind` is `settled`, `question`,
     * `approval`, `handback`, or `mixed` for a batch of several. `batchSize` and `waitMs` (since the oldest item was
     * owed) describe a send, `deferrals` how many checks a deferred notice waited through. IDs, enums, and numbers
     * only, never the notice text, a title, or an answer.
     */
    settlementNotice: 'agent_delegation.settlement_notice',
    /**
     * The user handed a taken-over Session back to the Agent that delegated it, or a hand-back grant was used or
     * dropped. `fields.outcome` is a closed enum: `granted`, `consumed` (the delegating Agent's follow-up used the
     * grant), `duplicate` (a grant was already pending), `invalidated` (something the grant was pinned to moved first),
     * or a refusal: `not_taken_over`, `child_busy`, `draft_active`, `child_changed`, `parent_gone`, or
     * `parent_changed`. `fields.reason` repeats the closed pin or guard that fired for `invalidated` and for a refusal
     * at use time. `fields.trigger` says who asked for a grant or refusal: `user`, or `auto` when Server Core handed
     * back a Session the user left alone (only its final outcome is logged, never a busy retry). IDs and enums only,
     * never a title, a prompt, or an answer.
     */
    handBack: 'agent_delegation.hand_back',
    /**
     * A scheduled retry changed state. `fields.outcome` is a closed enum: `scheduled`, `cancelled`, `fired` (the retry
     * started), `refused_at_fire` (with `fields.reason`, a `DelegationRetryScheduleOutcome`), `missed_window`,
     * `restored` (logged once per start with `fields.pending` and `fields.overdue` counts), `session_gone`,
     * `human_input_cancelled`, or `successor_found` (crash recovery found the successor already stored). `lateMs` is
     * how long after its time the fire ran, `waitMs` how long the schedule waits when it is made. IDs, enums, and
     * numbers only, never the task.
     */
    retrySchedule: 'agent_delegation.retry_schedule',
    /**
     * A delegating Agent read a page of its task's Chat (`agent.delegation.transcript`). `fields.outcome` is
     * `available` or `unavailable` (with `fields.reason`, a `DelegationTranscriptUnavailable`), plus whether it resumed
     * from a cursor, the page's row count and text length, whether any row was clipped, whether more rows remain, and
     * the read's duration. Counts and enums only, never row text, item IDs, or the cursor.
     */
    transcriptRead: 'agent_delegation.transcript_read',
    /**
     * An Agent read a page of the discussion of the Session that created its own (`agent.session.transcript`).
     * `fields.outcome` is `available` or `unavailable` (with `fields.reason`, an `AgentSessionTranscriptUnavailable`),
     * `fields.source` is `live`, `persisted`, or `null`, plus whether it resumed from a cursor, the page's row count
     * and text length, whether any row was clipped, whether persisted history was truncated, whether more rows remain,
     * and the read's duration. Counts and enums only, never row text, Session IDs, or the cursor.
     */
    creatorTranscriptRead: 'agent_delegation.creator_transcript_read',
    /**
     * A caller read a page of its settled tasks (`agent.delegation.history`). Fields: `principalKind` (closed),
     * `outcomeFilter` (an outcome or `none`), `hasQuery`, `queryLength` (a bucket: `0`, `1-8`, `9-32`, `33+`),
     * `entryCount`, `hasMore`, `durationMs`, and `result` (`ok` or `cursor_invalid`). Never the query, the cursor, a
     * title, a summary, or an entry's IDs.
     */
    historyRead: 'agent_delegation.history_read',
    /**
     * A `newSession` delegation named a folder (`projectPath`) instead of a Project ID, and the Server resolved it to a
     * Project. Fields: `outcome`, a closed enum: `created` (a new visible Project), `existing` (the folder was already
     * a visible top-level Project), `unhidden` (a hidden Project came back), `worktree` (the folder is a visible
     * Project's registered linked worktree: the Session runs there under that owner, nothing is added), or
     * `adopted_worktree` (a worktree of a hidden Project was promoted to top level), plus `principalKind` (closed) and
     * `durationMs`. Never the path.
     */
    projectAdded: 'agent_delegation.project_added',
    /**
     * A redirect of a running task was decided. Fields: `delegationId`, `outcome` (`delivered`, `replayed`, `refused`,
     * or `unknown`), `reason` (a `DelegationRedirectRefusal` value, or `null` when delivered), `principalKind`
     * (closed), `textLength` (a count), `redirectCount` (confirmed redirects after this one), and `durationMs`. Never
     * the text, the operation ID, or a path.
     */
    redirected: 'agent_delegation.redirected',
    /**
     * A settled task's history row was written or refused. Fields: `delegationId`, `outcome`, `failure` (closed),
     * `isInsert`, `compactedCount`, `durationMs`, and `result` (`ok` or `failed` with a closed `reason`: `constraint`,
     * `database`, or `unknown`). A failed write is retried by the task's next save. IDs and enums only.
     */
    historyRecorded: 'agent_delegation.history_recorded',
    /**
     * A delegated Agent opened a question for the Agent that delegated it. Fields: `delegationId`, `questionId`,
     * `optionCount`. Never the question text or its length.
     */
    questionAsked: 'agent_delegation.question_asked',
    /**
     * An open question was answered. Fields: `delegationId`, `questionId`, `answeredBy` (`parent` or `user`),
     * `latencyMs`. Never the answer text.
     */
    questionAnswered: 'agent_delegation.question_answered',
    /**
     * An open question closed without an answer. Fields: `delegationId`, `questionId`, `cancelReason`
     * (`child_cancelled`, `taken_over`, `host_reset`, or `task_ended`), `latencyMs`.
     */
    questionCancelled: 'agent_delegation.question_cancelled',
    /**
     * An open question became the user's to answer. Fields: `delegationId`, `questionId`, `escalationReason`
     * (`grace_elapsed` or `parent_gone`), `latencyMs`.
     */
    questionEscalated: 'agent_delegation.question_escalated',
    /**
     * A delegated Chat's permission request was observed. Fields: `delegationId`, `requestKind` (`command` or
     * `fileChange`), `coverageReason` (the closed `ApprovalCoverageReason`). Never the command, cwd, path, or tool
     * name.
     */
    approvalRequested: 'agent_delegation.approval_requested',
    /**
     * The Agent that delegated the task decided a request. Fields: `delegationId`, `requestKind`, `decision` (`accept`
     * or `decline`), `latencyMs`.
     */
    approvalDecided: 'agent_delegation.approval_decided',
    /**
     * A request became the user's to decide. Fields: `delegationId`, `requestKind`, `escalationReason` (the closed
     * `ApprovalEscalationReason`), `latencyMs`.
     */
    approvalEscalated: 'agent_delegation.approval_escalated',
    /**
     * A pending request ended without the delegating Agent's decision. Fields: `delegationId`, `requestKind`,
     * `cancelReason` (the closed `ApprovalCancelReason`), `latencyMs`.
     */
    approvalCancelled: 'agent_delegation.approval_cancelled',
    /**
     * An approval attempt was refused. Fields: `delegationId`, `requestKind`, `refusal` (the closed
     * `ApprovalCoverageReason`, or `stale` for a request that changed or was answered first).
     */
    approvalRefused: 'agent_delegation.approval_refused',
} as const;

export const agentDispatchLogEvents = {
    /**
     * Preparing a Claude Code, Antigravity, or Grok Build PTY launch marked its working directory trusted in that
     * provider's config. `fields.provider` names the provider and `fields.outcome` is its closed outcome
     * (`ClaudeFolderTrustOutcome`, `AntigravityFolderTrustOutcome`, or `GrokFolderTrustOutcome`); anything but
     * `granted` or `already_trusted` means the Agent opens on its trust prompt and the task waits at startup.
     */
    folderTrustPrepared: 'agent_dispatch.folder_trust_prepared',
    transitioned: 'agent_dispatch.transitioned',
} as const;

/**
 * Peer Inbox messages between Agent Endpoints (`caxri agent message`).
 */
export const agentMessageLogEvents = {
    /**
     * A Peer Message receipt changed status: admitted as `waiting` or `held`, approved, delivered by a pull, or ended
     * as `refused`, `expired`, `unavailable`, or `capacity`. Carries `messageId`, `previousStatus` (`null` when
     * admitted), `status`, a closed `reason` (`AgentMessageTransitionReason`), `durationMs` since the message was
     * created, the receiver's `queueDepth` (waiting plus held), `replyDepth`, `hasReplyTo`, and the opaque
     * `fromEndpointId` and `toEndpointId`. Never the body, a preview, a token, or a working directory.
     */
    transitioned: 'agent_message.transitioned',
} as const;

export const agentEndpointLogEvents = {
    messagingChangedListenerFailed: 'agent_endpoint.messaging_changed_listener_failed',
    retireFailed: 'agent_endpoint.retire_failed',
    retiredListenerFailed: 'agent_endpoint.retired_listener_failed',
} as const;

export const agentHooksLogEvents = {
    bridgeStarted: 'agent_hooks.bridge_started',
    configWritten: 'agent_hooks.config_written',
    executableMissing: 'agent_hooks.executable_missing',
    healthChanged: 'agent_hooks.health_changed',
    initializeFailed: 'agent_hooks.initialize_failed',
    launchPrepared: 'agent_hooks.launch_prepared',
    launchSummary: 'agent_hooks.launch_summary',
    lockFailed: 'agent_hooks.lock_failed',
    reconcileFailed: 'agent_hooks.reconcile_failed',
    repairNotConverged: 'agent_hooks.repair_not_converged',
    signalAccepted: 'agent_hooks.signal_accepted',
    signalFailed: 'agent_hooks.signal_failed',
    signalIgnored: 'agent_hooks.signal_ignored',
    signalRejected: 'agent_hooks.signal_rejected',
} as const;

export const agentNotificationsLogEvents = {
    decided: 'agent_notifications.decided',
    deliveryFallback: 'agent_notifications.delivery_fallback',
    operationFailed: 'agent_notifications.operation_failed',
    settingsRefreshSuppressed: 'agent_notifications.settings_refresh_suppressed',
} as const;
