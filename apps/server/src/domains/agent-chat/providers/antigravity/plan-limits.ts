import type {
    AgentChatModel,
    AgentChatModelSwitch,
    AgentChatUsageLimit,
    AgentUsageGuardSettings,
    UsageLimit,
} from '@caxri/protocol';
import {
    defaultAgentUsageGuardSettings,
    isUsageQuotaGroupForModel,
    usageGuardThresholdForWindow,
} from '@caxri/protocol';

import type { AntigravityUsageAnswer } from '../../../agents';

/**
 * How long a `/usage` answer stands before the next read runs the command again. The status bar polls every 2 seconds
 * and each read spawns `agy`, while the quota moves slowly; a turn that ran into the limit reads afresh instead.
 */
export const ANTIGRAVITY_PLAN_LIMITS_REFRESH_MS = 60_000;

/**
 * How soon a `/usage` read that failed (timeout, spawn error) runs again.
 */
export const ANTIGRAVITY_PLAN_LIMITS_RETRY_MS = 10_000;

type PlanLimitsReading = Omit<UsageLimit, 'provider'>;

/**
 * An Antigravity Chat's plan windows from its CLI's own `/usage` command: at most one command at a time, a reading
 * reused for {@link ANTIGRAVITY_PLAN_LIMITS_REFRESH_MS}. A failed read keeps the last good reading and retries after
 * {@link ANTIGRAVITY_PLAN_LIMITS_RETRY_MS}; a signed-out read drops it, since those windows no longer apply.
 */
export class AntigravityPlanLimits {
    private reading: PlanLimitsReading | undefined;

    private readAt = -Infinity;

    private inFlight: Promise<PlanLimitsReading | undefined> | undefined;

    constructor(
        private readonly run: () => Promise<AntigravityUsageAnswer>,
        private readonly now: () => number = Date.now,
        /**
         * Hears every signed-in reading, so the usage guards see the quota a running Chat reads (issue #4339).
         */
        private readonly onReading?: (reading: PlanLimitsReading) => void,
    ) {}

    private async refresh(): Promise<PlanLimitsReading | undefined> {
        try {
            const answer = await this.run();
            if (answer.status === 'unknown') {
                // A timeout or spawn failure says nothing about the quota: keep the last reading and try again
                // after a short pause instead of hiding the limit for the whole reuse window.
                this.readAt =
                    this.now() -
                    ANTIGRAVITY_PLAN_LIMITS_REFRESH_MS +
                    ANTIGRAVITY_PLAN_LIMITS_RETRY_MS;
                return this.reading;
            }
            this.readAt = this.now();
            this.reading = answer.status === 'signedIn' ? answer.limit : undefined;
            if (this.reading) this.onReading?.(this.reading);
            return this.reading;
        } finally {
            this.inFlight = undefined;
        }
    }

    /**
     * The current reading; `isFresh` skips the reuse window, for a turn that just ran into the limit.
     */
    read(isFresh = false): Promise<PlanLimitsReading | undefined> {
        if (!isFresh && this.now() - this.readAt < ANTIGRAVITY_PLAN_LIMITS_REFRESH_MS)
            return Promise.resolve(this.reading);
        this.inFlight ??= this.refresh();
        return this.inFlight;
    }
}

/**
 * Whether a quota group covers `model`, by its id or its display name (`Claude Opus 5.5`).
 */
function isGroupFor(group: string | undefined, model: Pick<AgentChatModel, 'displayName' | 'id'>) {
    return (
        isUsageQuotaGroupForModel(group, model.id) ||
        isUsageQuotaGroupForModel(group, model.displayName)
    );
}

/**
 * The model of another quota group a Chat on `currentModel` can continue on (issue #4339): one whose group has room in
 * every window, below the 5-hour guard and short of a used-up weekly window. Claude Opus comes first, as the strongest
 * model of the group that is not Gemini; otherwise the first such model `agy` lists. `undefined` when the reading names
 * no groups or every other group is short of quota too.
 */
export function antigravityFallbackModel(
    reading: Pick<UsageLimit, 'windows'> | undefined,
    currentModel: string | undefined,
    models: readonly AgentChatModel[] | undefined,
    thresholds: AgentUsageGuardSettings = defaultAgentUsageGuardSettings('antigravity'),
): AgentChatModelSwitch | undefined {
    const windows = (reading?.windows ?? []).filter((window) => window.group !== undefined);
    if (!models || windows.length === 0) return undefined;
    const current = models.find((model) => model.id === currentModel) ?? {
        id: currentModel ?? '',
        displayName: currentModel ?? '',
    };
    const groups = new Set(windows.map((window) => window.group!));
    const hasRoom = (group: string) =>
        windows.every((window) => {
            if (window.group !== group) return true;
            const threshold =
                window.scope === undefined
                    ? null
                    : usageGuardThresholdForWindow(thresholds, window.scope);
            return window.usedPercent < (threshold ?? 100);
        });
    const candidates = models.filter((model) => {
        const own = [...groups].filter((group) => isGroupFor(group, model));
        return (
            own.length > 0 &&
            own.every((group) => !isGroupFor(group, current)) &&
            own.every((group) => hasRoom(group))
        );
    });
    const isOpus = (model: AgentChatModel) =>
        /opus/iu.test(model.id) || /opus/iu.test(model.displayName);
    const chosen = candidates.find(isOpus) ?? candidates.at(0);
    return chosen && { model: chosen.id, displayName: chosen.displayName };
}

/**
 * The model a 5-hour guard card offers before Server Core has read the quota in this lifetime: a restart keeps the
 * guard (`app_state`) but not the reading, and a Chat the guard holds never starts a turn that would read it. Any model
 * outside the guarded group, Claude Opus first; the switch itself fails with `USAGE_LIMITED` if that group is held
 * too.
 */
export function antigravityGuardFallbackModel(
    guardedGroup: string | undefined,
    currentModel: string | undefined,
    models: readonly AgentChatModel[] | undefined,
): AgentChatModelSwitch | undefined {
    const candidates = (models ?? []).filter(
        (model) => model.id !== currentModel && !isGroupFor(guardedGroup, model),
    );
    const chosen =
        candidates.find((model) => /opus/iu.test(model.id) || /opus/iu.test(model.displayName)) ??
        candidates.at(0);
    return chosen && { model: chosen.id, displayName: chosen.displayName };
}

/**
 * The used-up window a turn on `model` failed on: the latest-resetting full window of the model's quota group, or of
 * any group when none names the model. Without a full window the limit is unknown, as for a reading that failed.
 */
export function antigravityUsageLimit(
    reading: PlanLimitsReading | undefined,
    model: string | undefined,
): AgentChatUsageLimit {
    const full = (reading?.windows ?? []).filter((window) => window.usedPercent >= 100);
    const own = full.filter((window) => isUsageQuotaGroupForModel(window.group, model));
    const candidates = own.length > 0 ? own : full;
    let latest: (typeof full)[number] | undefined;
    for (const window of candidates)
        if (!latest || (window.resetsAt ?? 0) > (latest.resetsAt ?? 0)) latest = window;
    if (!latest) return { window: 'unknown' };
    return {
        window: latest.scope ?? 'unknown',
        ...(latest.group !== undefined && { group: latest.group }),
        ...(latest.resetsAt !== undefined && { resetsAt: latest.resetsAt }),
    };
}
