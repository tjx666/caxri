import type { SessionRecord } from '@caxri/protocol';

/**
 * The two identity fields are real Electron `NotificationConstructorOptions` on macOS and Windows, not Caxri-private
 * bookkeeping: `id` maps to the `UNNotificationRequest` identifier, so a later banner with the same `id` replaces the
 * one still on screen, and `groupId` maps to the `threadIdentifier` that stacks Caxri's banners together in
 * Notification Center. The alerter backend reproduces the same replacement rule through its `--group` flag.
 */
export interface AgentSystemNotification {
    body: string;
    groupId: string;
    id: string;
    /**
     * Second line under the title; Electron's macOS-only `subtitle` option and alerter's `--subtitle`.
     */
    subtitle?: string;
    title: string;
}

export interface AgentSystemNotificationHandle {
    close(): void;
}

/**
 * Why a newly raised Session attention did or did not become a banner. `shown` is the only success; every other value
 * names the single gate that stopped it, so a missing or unexpected notification can be explained from the log alone.
 */
export type AgentNotificationOutcome =
    | 'shown'
    | 'archived'
    | 'read'
    | 'visible'
    /**
     * A Caxri window is in the foreground: the sidebar already shows the attention, so a banner would only interrupt.
     */
    | 'appFocused'
    | 'disabled'
    | 'noProvider'
    | 'belowThreshold'
    | 'unsupportedAttention'
    | 'settingsStale'
    /**
     * The Session changed (newer attention, read, or became visible) while the reply summary was loading.
     */
    | 'superseded';

export interface AgentNotificationDecision {
    attentionGeneration: number;
    attentionKind: SessionRecord['lastAttentionKind'];
    /**
     * Turn duration used for the completion threshold; absent when no turn start was observed.
     */
    durationMs?: number;
    outcome: AgentNotificationOutcome;
    /**
     * How the completed-turn reply summary resolved; present only for completed-turn banners that reached delivery.
     */
    replySummary?: ReplySummaryOutcome;
    sessionId: string;
}

/**
 * `included` is the only case with text; `empty` means the transcript had no closing reply (or the provider has no
 * transcript parser), `timeout` and `failed` mean the read itself did not answer.
 */
export type ReplySummaryOutcome = 'included' | 'empty' | 'timeout' | 'failed';
