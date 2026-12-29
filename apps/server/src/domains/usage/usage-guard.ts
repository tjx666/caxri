import type {
    AgentChatHandoff,
    AgentProvider,
    AgentUsageGuard,
    AgentUsageGuardSettings,
    UsageGuardWindow,
    UsageLimit,
} from '@caxri/protocol';
import {
    agentProviderCatalog,
    CaxriError,
    DEFAULT_WEEKLY_USAGE_GUARD_PERCENT,
    defaultAgentUsageGuardSettings,
    hasUsableCredits,
    isUsageQuotaGroupForModel,
    sessionGuardWindows,
    usageGuardThresholdForWindow,
    weeklyUsageGuardWindows,
} from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';
import { notifyListeners } from '@caxri/utils';

import type { AppStateValue, CaxriDatabase } from '../db';

type StoredGuard = AppStateValue<'agentUsageGuards'>[number];

/**
 * Storage key for one guard: provider, window (`session` or `weekly`), and optional model group (`Gemini`).
 */
function guardKey(provider: AgentProvider, window: UsageGuardWindow, group?: string): string {
    return group === undefined ? `${provider}\n${window}` : `${provider}\n${window}\n${group}`;
}

function storedKey(guard: StoredGuard): string {
    return guardKey(guard.provider, guard.window, guard.group);
}

/**
 * The ordinary model requests the guard refuses, for the log. Closed so refusals can be counted per path without text.
 */
export type UsageGuardPath =
    | 'chat_send'
    | 'chat_command'
    | 'chat_queue'
    | 'chat_side_question'
    | 'away_recap'
    | 'idle_compaction'
    | 'delegation'
    | 'dispatch'
    | 'auto_naming';

type GuardOutcome =
    | 'armed'
    | 'window_reset'
    | 'window_changed'
    | 'threshold_changed'
    | 'bypassed'
    | 'credits_available'
    | 'refused'
    | 'handoff_started'
    | 'handoff_generated'
    | 'handoff_failed';

/**
 * Two readings of one window can disagree on its reset by seconds (a transcript and `/usage` round differently); a
 * reset further apart than this is another window.
 */
const SAME_WINDOW_TOLERANCE_MS = 60 * 60_000;

/**
 * `setTimeout` clamps a longer delay to 1 ms; a weekly window is shorter, but a corrupt reset must not spin.
 */
const MAX_TIMER_MS = 2_147_483_647;

const MAX_BYPASSED_TERMINAL_IDS = 64;

function isBypassedFor(guard: StoredGuard, terminalId?: string): boolean {
    if (guard.bypassed) return true;
    return terminalId !== undefined && (guard.bypassedTerminalIds?.includes(terminalId) ?? false);
}

/**
 * Per-provider usage guard enforcing configured 5-hour (`session`) and weekly (`weekly`) usage thresholds (issues
 * #2580, #4339, #4496). When a reading reaches the configured cap for a window, ordinary model requests for that
 * provider (or model group, for providers that report grouped windows such as Antigravity) are refused until
 * `resetsAt`. Guards are sticky within a window so a slightly lower reading never releases the reserve; a window reset,
 * another account's window, usable credits at the built-in 99% weekly cap, raising/clearing the threshold, or an
 * explicit bypass (`scope: 'chat'` for one Chat or `scope: 'all'` for the window) lifts or admits requests.
 */
export class AgentUsageGuards {
    private readonly guards = new Map<string, StoredGuard>();
    /**
     * Each provider's latest plan reading, used for threshold reconciliation and Antigravity fallback model selection.
     */
    private readonly lastLimits = new Map<AgentProvider, Pick<UsageLimit, 'windows' | 'credits'>>();
    private readonly listeners = new Set<(provider: AgentProvider) => void>();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly options: {
            database: Pick<CaxriDatabase, 'getAppState' | 'setAppState'>;
            logger: StructuredLogger;
            thresholds?: (provider: AgentProvider) => AgentUsageGuardSettings;
            now?: () => number;
        },
    ) {
        for (const guard of this.load()) this.guards.set(storedKey(guard), guard);
        this.expire();
    }

    private now(): number {
        return this.options.now?.() ?? Date.now();
    }

    private load(): StoredGuard[] {
        try {
            return this.options.database.getAppState('agentUsageGuards') ?? [];
        } catch {
            // A record this build cannot read is dropped: the next reading arms the guard again.
            return [];
        }
    }

    private save(): void {
        this.options.database.setAppState('agentUsageGuards', this.guards.values().toArray());
    }

    private log(
        provider: AgentProvider,
        outcome: GuardOutcome,
        fields: Record<string, string | number | null> = {},
    ): void {
        this.options.logger.write(
            outcome === 'refused' || outcome === 'handoff_failed' ? 'warn' : 'info',
            logEventCatalog.usage.guard,
            { fields: { provider, outcome, ...fields } },
        );
    }

    private changed(provider: AgentProvider): void {
        this.save();
        this.schedule();
        notifyListeners(this.listeners, provider);
    }

    /**
     * Lifts every guard whose window has reset.
     */
    private expire(): void {
        const now = this.now();
        for (const [key, guard] of this.guards) {
            if (guard.resetsAt > now) continue;
            this.guards.delete(key);
            this.log(guard.provider, 'window_reset', {
                window: guard.window,
                durationMs: now - guard.armedAt,
            });
            this.changed(guard.provider);
        }
        this.schedule();
    }

    private schedule(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        const resets = this.guards.values().map((guard) => guard.resetsAt);
        const next = Math.min(...resets);
        if (!Number.isFinite(next)) return;
        const delay = Math.max(0, next - this.now());
        this.timer = setTimeout(() => this.expire(), Math.min(MAX_TIMER_MS, delay));
        this.timer.unref();
    }

    private lift(
        provider: AgentProvider,
        outcome: 'window_reset' | 'window_changed' | 'credits_available' | 'threshold_changed',
        key: string,
    ): void {
        const now = this.now();
        const guard = this.guards.get(key);
        if (!guard) return;
        this.guards.delete(key);
        this.log(provider, outcome, {
            window: guard.window,
            durationMs: now - guard.armedAt,
        });
        this.changed(provider);
    }

    private armed(key: string): StoredGuard | undefined {
        const guard = this.guards.get(key);
        return guard && guard.resetsAt > this.now() ? guard : undefined;
    }

    private findStoredFor(
        provider: AgentProvider,
        model: string | undefined,
        terminalId?: string,
    ): [string, StoredGuard] | undefined {
        const now = this.now();
        let fallbackSession: [string, StoredGuard] | undefined;
        for (const [key, guard] of this.guards) {
            if (guard.provider !== provider || guard.resetsAt <= now) continue;
            if (isBypassedFor(guard, terminalId)) continue;
            if (
                guard.group !== undefined &&
                (model === undefined || !isUsageQuotaGroupForModel(guard.group, model))
            )
                continue;
            if (guard.window === 'weekly') return [key, guard];
            fallbackSession ??= [key, guard];
        }
        return fallbackSession;
    }

    private view(guard: StoredGuard): AgentUsageGuard {
        const { provider, window, group, thresholdPercent, usedPercent, resetsAt, handoff } = guard;
        return {
            provider,
            window,
            ...(group !== undefined && { group }),
            ...(thresholdPercent !== undefined && { thresholdPercent }),
            usedPercent,
            resetsAt,
            handoff,
        };
    }

    private observeWindow(
        provider: AgentProvider,
        window: UsageGuardWindow,
        threshold: number | null,
        limit: Pick<UsageLimit, 'windows' | 'credits'>,
        atGuard: Array<{ group?: string; usedPercent: number; resetsAt: number }>,
    ): void {
        const now = this.now();
        for (const candidate of atGuard) {
            const key = guardKey(provider, window, candidate.group);
            const existing = this.armed(key);
            if (
                existing &&
                Math.abs(existing.resetsAt - candidate.resetsAt) < SAME_WINDOW_TOLERANCE_MS
            ) {
                if (candidate.usedPercent > existing.usedPercent) {
                    this.guards.set(key, { ...existing, usedPercent: candidate.usedPercent });
                    this.changed(provider);
                }
                continue;
            }
            this.guards.set(key, {
                provider,
                window,
                ...(candidate.group !== undefined && { group: candidate.group }),
                ...(threshold !== null && { thresholdPercent: threshold }),
                usedPercent: candidate.usedPercent,
                resetsAt: candidate.resetsAt,
                armedAt: now,
                handoff: 'available',
            });
            this.log(provider, 'armed', {
                window,
                usedPercent: Math.floor(candidate.usedPercent),
                resetsInMs: Math.max(0, candidate.resetsAt - now),
            });
            this.changed(provider);
        }

        for (const reading of limit.windows) {
            const { group, resetsAt, scope } = reading;
            if (scope !== window) continue;
            if (atGuard.some((item) => item.group === group)) continue;
            const key = guardKey(provider, window, group);
            const existing = this.armed(key);
            if (
                !existing ||
                !resetsAt ||
                resetsAt <= now ||
                Math.abs(resetsAt - existing.resetsAt) < SAME_WINDOW_TOLERANCE_MS
            )
                continue;
            this.lift(
                provider,
                resetsAt > existing.resetsAt ? 'window_reset' : 'window_changed',
                key,
            );
        }
    }

    /**
     * One reading of the provider's plan windows, from any source: a transcript, `/usage`, or a live rate-limit event.
     */
    observe(provider: AgentProvider, limit: Pick<UsageLimit, 'windows' | 'credits'>): void {
        this.lastLimits.set(provider, limit);
        const now = this.now();
        const thresholds = this.thresholdsFor(provider);

        this.observeWindow(
            provider,
            'session',
            thresholds.fiveHourMaxPercent,
            limit,
            sessionGuardWindows(limit, now, thresholds.fiveHourMaxPercent),
        );

        const weeklyThreshold = thresholds.weeklyMaxPercent;
        if (
            weeklyThreshold !== null &&
            weeklyThreshold >= DEFAULT_WEEKLY_USAGE_GUARD_PERCENT &&
            hasUsableCredits(limit.credits)
        ) {
            for (const [key, guard] of this.guards)
                if (
                    guard.provider === provider &&
                    guard.window === 'weekly' &&
                    guard.resetsAt > now
                )
                    this.lift(provider, 'credits_available', key);
            return;
        }
        this.observeWindow(
            provider,
            'weekly',
            weeklyThreshold,
            limit,
            weeklyUsageGuardWindows(limit, now, weeklyThreshold),
        );
    }

    /**
     * Re-evaluates active guards and cached readings immediately after `settings.jsonc` changes.
     */
    reconcileThresholds(): void {
        const now = this.now();
        for (const [key, guard] of this.guards) {
            const threshold = usageGuardThresholdForWindow(
                this.thresholdsFor(guard.provider),
                guard.window,
            );
            if (threshold === null) {
                this.lift(guard.provider, 'threshold_changed', key);
                continue;
            }
            const reading = this.lastLimits
                .get(guard.provider)
                ?.windows.find(
                    (candidate) =>
                        candidate.scope === guard.window &&
                        candidate.group === guard.group &&
                        candidate.resetsAt !== undefined &&
                        candidate.resetsAt > now &&
                        Math.abs(candidate.resetsAt - guard.resetsAt) < SAME_WINDOW_TOLERANCE_MS,
                );
            // Match `observeWindow`: keep the highest usage observed in this window so a transient dip does not lift
            // an armed guard prematurely when a user raises the threshold slightly below the recorded peak.
            const latestUsed = reading
                ? Math.max(guard.usedPercent, reading.usedPercent)
                : guard.usedPercent;
            if (latestUsed < threshold) {
                this.lift(guard.provider, 'threshold_changed', key);
                continue;
            }
            if (guard.thresholdPercent !== threshold) {
                const isTightened = threshold < (guard.thresholdPercent ?? 100);
                const next: StoredGuard = {
                    ...guard,
                    thresholdPercent: threshold,
                    usedPercent: latestUsed,
                };
                if (isTightened) {
                    delete next.bypassed;
                    delete next.bypassedTerminalIds;
                }
                this.guards.set(key, next);
                this.log(guard.provider, 'threshold_changed', {
                    window: guard.window,
                    usedPercent: Math.floor(latestUsed),
                    durationMs: this.now() - guard.armedAt,
                });
                this.changed(guard.provider);
            }
        }
        for (const [provider, lastLimit] of this.lastLimits) this.observe(provider, lastLimit);
    }

    /**
     * The active threshold settings for one provider.
     */
    thresholdsFor(provider: AgentProvider): AgentUsageGuardSettings {
        return this.options.thresholds?.(provider) ?? defaultAgentUsageGuardSettings(provider);
    }

    /**
     * The account-blocking guard for callers without a target model or Chat (delegation, dispatch, auto-naming,
     * continuation targets, PTY banner). Prefers ungrouped weekly over ungrouped session. For grouped-only providers
     * (Antigravity), returns the soonest-lifting group guard only when every known group is currently guarded.
     * `lastLimits` is kept in memory, so after a Server Core restart this returns `undefined` for grouped providers
     * until the first plan-limit reading repopulates the known groups.
     */
    current(provider: AgentProvider): AgentUsageGuard | undefined {
        const now = this.now();
        const ungroupedWeekly = this.armed(guardKey(provider, 'weekly'));
        if (ungroupedWeekly && !ungroupedWeekly.bypassed) return this.view(ungroupedWeekly);
        const ungroupedSession = this.armed(guardKey(provider, 'session'));
        if (ungroupedSession && !ungroupedSession.bypassed) return this.view(ungroupedSession);

        const knownGroups = new Set(
            (this.lastLimits.get(provider)?.windows ?? [])
                .map((window) => window.group)
                .filter((group): group is string => group !== undefined),
        );
        if (knownGroups.size === 0) return undefined;

        const groupGuards: StoredGuard[] = [];
        for (const group of knownGroups) {
            const matching = this.guards
                .values()
                .filter(
                    (guard) =>
                        guard.provider === provider &&
                        guard.group === group &&
                        guard.resetsAt > now &&
                        !guard.bypassed,
                )
                .toArray();
            if (matching.length === 0) return undefined;
            const chosen = matching.find((guard) => guard.window === 'weekly') ?? matching[0];
            groupGuards.push(chosen);
        }
        groupGuards.sort((left, right) => left.resetsAt - right.resetsAt);
        return groupGuards[0] ? this.view(groupGuards[0]) : undefined;
    }

    /**
     * The guard a request on `model` (optionally scoped to `terminalId`) meets: weekly before session, skipping any
     * guard bypassed globally or for `terminalId`.
     */
    currentFor(
        provider: AgentProvider,
        model: string | undefined,
        terminalId?: string,
    ): AgentUsageGuard | undefined {
        const found = this.findStoredFor(provider, model, terminalId);
        return found ? this.view(found[1]) : undefined;
    }

    /**
     * The provider's latest plan windows from any reading, for the model a group guard card offers.
     */
    windows(provider: AgentProvider): UsageLimit['windows'] | undefined {
        return this.lastLimits.get(provider)?.windows;
    }

    /**
     * The hand-off document a Chat produced on the ungrouped weekly window's lease, if it is the Chat that spent it.
     */
    document(provider: AgentProvider, terminalId: string): AgentChatHandoff | undefined {
        const guard = this.guards.get(guardKey(provider, 'weekly'));
        return guard?.handoffTerminalId === terminalId ? guard.document : undefined;
    }

    /**
     * Refuses an ordinary model request while the provider's account (or model group) is at the guard, with
     * `USAGE_LIMITED` and the reset time.
     */
    assertAdmitted(
        provider: AgentProvider,
        path: UsageGuardPath,
        model?: string,
        terminalId?: string,
    ): void {
        const guard = this.currentFor(provider, model, terminalId);
        if (!guard) return;
        this.log(provider, 'refused', { window: guard.window, path });
        const name = agentProviderCatalog[provider].displayName;
        const percent = Math.floor(guard.usedPercent);
        const target = guard.group ? `${name} ${guard.group}` : name;
        const windowLabel = guard.window === 'session' ? '5-hour' : 'weekly';
        throw new CaxriError(
            'USAGE_LIMITED',
            `${target} ${windowLabel} usage is at ${percent}%; new requests are paused until the ${windowLabel} limit resets`,
            { provider, resetsAt: guard.resetsAt },
        );
    }

    /**
     * Admits requests past the active guard for the rest of its window. `scope: 'chat'` admits only `terminalId`'s
     * direct requests without waking other paused Chats, queues, or delegations; `scope: 'all'` lifts the guard for the
     * whole account (or model group).
     */
    bypass(
        provider: AgentProvider,
        model?: string,
        options?: { scope?: 'chat' | 'all'; terminalId?: string },
    ): void {
        const scope = options?.scope ?? 'all';
        const terminalId = options?.terminalId;
        const found = this.findStoredFor(
            provider,
            model,
            scope === 'chat' ? terminalId : undefined,
        );
        if (!found) return;
        const [key, guard] = found;
        if (scope === 'chat' && terminalId !== undefined) {
            const existing = guard.bypassedTerminalIds ?? [];
            if (existing.includes(terminalId)) return;
            const nextIds = [...existing, terminalId].slice(-MAX_BYPASSED_TERMINAL_IDS);
            this.guards.set(key, { ...guard, bypassedTerminalIds: nextIds });
        } else {
            this.guards.set(key, { ...guard, bypassed: true });
        }
        this.log(provider, 'bypassed', {
            scope,
            window: guard.window,
            usedPercent: Math.floor(guard.usedPercent),
            durationMs: this.now() - guard.armedAt,
        });
        this.changed(provider);
    }

    subscribe(listener: (provider: AgentProvider) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /**
     * Spends the ungrouped weekly window's one hand-off lease for this Chat. Fails with `CONFLICT` once any Chat of the
     * account spent it, and when no ungrouped weekly guard is active.
     */
    claimHandoff(provider: AgentProvider, terminalId: string): void {
        const key = guardKey(provider, 'weekly');
        const guard = this.armed(key);
        if (!guard || guard.bypassed)
            throw new CaxriError('CONFLICT', 'Usage is not at the weekly guard');
        if (guard.handoff !== 'available')
            throw new CaxriError(
                'CONFLICT',
                'The hand-off for this weekly window was already generated',
            );
        this.guards.set(key, {
            ...guard,
            handoff: 'generating',
            handoffTerminalId: terminalId,
            document: { status: 'generating', startedAt: this.now() },
        });
        this.log(provider, 'handoff_started');
        this.changed(provider);
    }

    /**
     * Records what the lease produced. The lease stays spent whatever the outcome: the budget it protected is gone.
     */
    settleHandoff(provider: AgentProvider, terminalId: string, document: AgentChatHandoff): void {
        const key = guardKey(provider, 'weekly');
        const guard = this.guards.get(key);
        if (guard?.handoffTerminalId !== terminalId) return;
        this.guards.set(key, { ...guard, handoff: 'used', document });
        if (document.status === 'failed')
            this.log(provider, 'handoff_failed', { reason: document.reason });
        else this.log(provider, 'handoff_generated');
        this.changed(provider);
    }

    close(): void {
        clearTimeout(this.timer);
        this.listeners.clear();
    }
}
