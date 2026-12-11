import type { ServerEvent } from '@caxri/protocol';
import { isCaxriError } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';
import { BrowserWindow } from 'electron';

import type { DesktopServerConnection } from '../connection/server-connection';
import { activateSession } from '../external-activation/session-activation';
import type { AgentNotificationDelivery } from './agent-notification-delivery';
import type {
    AgentNotificationCoordinator,
    AgentNotificationDecision,
} from './agent-notifications';
import { createAgentNotificationCoordinator } from './agent-notifications';

interface DesktopAgentNotificationOptions {
    /**
     * The process-wide delivery shared with delivery-failure alerts; see `AgentNotificationDelivery`.
     */
    delivery: AgentNotificationDelivery;
    focusMainWindow: (windowKey?: string) => Promise<BrowserWindow>;
    /**
     * Whether some window is showing the Session to the user right now; see `WindowPresenceRegistry.isSessionShown`.
     */
    isSessionShown: (sessionId: string) => boolean;
    logger: () => StructuredLogger | undefined;
    supervisor: DesktopServerConnection;
    sendEvent: (event: ServerEvent) => void;
}

/**
 * True while any Caxri window (a workbench window or Caxri Bot) is the focused, visible, unminimized app window.
 */
function isCaxriWindowFocused(): boolean {
    const window = BrowserWindow.getFocusedWindow();
    return window !== null && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
}

/**
 * Outcomes that mean "the user is already looking, or the turn was too short to matter". Each is expected behavior, so
 * a record per decision explains nothing: production wrote ~8,400 of them in 17 days (`appFocused` alone 5,078) beside
 * ~2,100 delivered notifications, rotating real incidents out of `desktop.jsonl`. They are counted per window instead.
 */
const ROUTINE_OUTCOMES: ReadonlySet<AgentNotificationDecision['outcome']> = new Set([
    'appFocused',
    'belowThreshold',
    'read',
    'superseded',
    'visible',
]);

/**
 * How long routine outcomes accumulate before one aggregate record is written.
 */
const DECISION_WINDOW_MS = 10 * 60_000;

export interface DecisionLogRecord {
    fields: Record<string, boolean | number | string | null>;
}

/**
 * Turns the stream of notification decisions into the records worth writing. A delivered notification or a gate that
 * can explain a missing one (`disabled`, `noProvider`, `unsupportedAttention`, `settingsStale`, `archived`) keeps its
 * own record. Routine outcomes only increment a counter; the counters are written as one `outcome: 'routineWindow'`
 * record when a decision arrives after the window elapsed, so an idle app writes nothing and a busy one writes at most
 * one line per ten minutes. Windows close lazily; {@link DecisionLog.flush} writes the last partial one.
 */
export class DecisionLog {
    private counts = new Map<string, number>();
    private startedAt?: number;

    constructor(
        private readonly windowMs = DECISION_WINDOW_MS,
        private readonly now: () => number = Date.now,
    ) {}

    record(decision: AgentNotificationDecision): DecisionLogRecord[] {
        const records: DecisionLogRecord[] = [];
        const now = this.now();
        if (this.startedAt !== undefined && now - this.startedAt >= this.windowMs) {
            const aggregate = this.flush();
            if (aggregate) records.push(aggregate);
        }
        if (ROUTINE_OUTCOMES.has(decision.outcome)) {
            this.startedAt ??= now;
            this.counts.set(decision.outcome, (this.counts.get(decision.outcome) ?? 0) + 1);
            return records;
        }
        records.push({
            fields: {
                attentionGeneration: decision.attentionGeneration,
                attentionKind: decision.attentionKind ?? null,
                durationMs: decision.durationMs ?? null,
                outcome: decision.outcome,
                replySummary: decision.replySummary ?? null,
                sessionId: decision.sessionId,
            },
        });
        return records;
    }

    /**
     * Returns and resets the open window; `undefined` when no routine outcome was counted.
     */
    flush(): DecisionLogRecord | undefined {
        if (this.counts.size === 0) return undefined;
        const fields: DecisionLogRecord['fields'] = { outcome: 'routineWindow' };
        for (const [outcome, count] of this.counts)
            fields[`count${outcome[0].toUpperCase()}${outcome.slice(1)}`] = count;
        this.counts = new Map();
        this.startedAt = undefined;
        return { fields };
    }
}

/**
 * Binds the pure attention coordinator to Electron and the exact Desktop Server lease. A click revalidates the Session
 * before changing durable selection, so stale system notifications cannot navigate to an archived or deleted Session.
 */
export function createDesktopAgentNotifications({
    delivery,
    focusMainWindow,
    isSessionShown,
    logger,
    supervisor,
    sendEvent,
}: DesktopAgentNotificationOptions): AgentNotificationCoordinator {
    const decisionLog = new DecisionLog();
    return createAgentNotificationCoordinator({
        activateSession: async (sessionId) => {
            await activateSession({ focusMainWindow, supervisor }, sessionId);
        },
        isAppFocused: isCaxriWindowFocused,
        isSessionVisible: isSessionShown,
        loadBootstrap: () => supervisor.request('app.bootstrap'),
        loadRecords: (parameters) => supervisor.request('app.records', parameters),
        loadReplySummary: async (sessionId) =>
            (await supervisor.request('agent.replySummary', { sessionId })).summary,
        loadSettings: async () => (await supervisor.request('settings.get')).value,
        onDecision: (decision) => {
            if (
                decision.outcome === 'shown' &&
                (decision.attentionKind === 'waiting' || decision.attentionKind === 'completed')
            ) {
                sendEvent({
                    event: 'agent.notification',
                    payload: {
                        sessionId: decision.sessionId,
                        attentionKind: decision.attentionKind,
                    },
                });
            }
            for (const { fields } of decisionLog.record(decision))
                logger()?.write('info', logEventCatalog.agentNotifications.decided, { fields });
        },
        onNotificationsSuppressed: (count) => {
            logger()?.write('info', logEventCatalog.agentNotifications.settingsRefreshSuppressed, {
                fields: { suppressedCount: count },
            });
        },
        onError: (error) => {
            const errorKind = isCaxriError(error)
                ? error.code
                : error instanceof Error
                  ? error.name
                  : typeof error;
            logger()?.write('warn', logEventCatalog.agentNotifications.operationFailed, {
                fields: { errorKind },
            });
        },
        showNotification: (notification, onClick) => delivery.show(notification, onClick),
    });
}
