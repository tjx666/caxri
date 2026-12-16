import type { AgentChatHandoff, AgentProvider, AgentUsageGuard, UsageLimit } from '@caxri/protocol';
import {
    agentProviderCatalog,
    CaxriError,
    hasUsableCredits,
    isUsageQuotaGroupForModel,
    sessionGuardWindows,
    weeklyUsageGuardWindow,
} from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';
import { notifyListeners } from '@caxri/utils';

import type { AppStateValue, CaxriDatabase } from '../db';

type StoredGuard = AppStateValue<'agentUsageGuards'>[number];

/**
 * Where a guard is kept: the provider for its account's weekly guard, the provider and model group for a 5-hour one.
 */
function guardKey(provider: AgentProvider, group?: string): string {
    return group === undefined ? provider : `${provider}\n${group}`;
}

function storedKey(guard: StoredGuard): string {
    return guardKey(guard.provider, guard.window === 'session' ? guard.group : undefined);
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
    | 'bypassed'
    | 'credits_available'
    | 'refused'
    | 'handoff_started'
    | 'handoff_generated'
    | 'handoff_failed';

/**
 * Two readings of one weekly window can disagree on its reset by seconds (a transcript and `/usage` round differently);
 * a reset further apart than this is another window.
 */
const SAME_WINDOW_TOLERANCE_MS = 60 * 60_000;

/**
 * `setTimeout` clamps a longer delay to 1 ms; a weekly window is shorter, but a corrupt reset must not spin.
 */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * The weekly usage guard of each provider account (issue #2580). Once the provider's raw weekly figure reaches
 * `AGENT_USAGE_GUARD_PERCENT`, every ordinary model request for that account is refused until the window's `resetsAt`,
 * keeping the last percent for one hand-off. The guard is sticky for its window: a later, lower reading of the same
 * window does not lift it (the remaining budget is what it protects); a reading of another window, reaching `resetsAt`,
 * or a reading that reports usable credits (the account keeps working past its window by spending them) does. Another
 * window may reset earlier as well as later: signing in to another account of the same provider reports that account's
 * week. The user may also bypass the guard for the rest of its window ({@link AgentUsageGuards.bypass}).
 *
 * The account is the provider for now: Caxri runs one sign-in per provider, and per-account isolation follows once
 * accounts are told apart. Persisted in `app_state` so a restart neither lifts the guard early nor grants a second
 * hand-off in the same window.
 *
 * Antigravity splits its quota into model groups, each with its own 5-hour window, so a group at
 * `AGENT_SESSION_GUARD_PERCENT` gets a guard of its own (issue #4339): it holds only requests on that group's models,
 * keeping the rest for one compaction before the Chat moves to another group's model, and is kept and lifted like the
 * weekly one, per group.
 */
export class AgentUsageGuards {
    private readonly guards = new Map<string, StoredGuard>();
    /**
     * Each provider's latest plan windows, for the model a 5-hour guard card offers to continue on.
     */
    private readonly readings = new Map<AgentProvider, UsageLimit['windows']>();
    private readonly listeners = new Set<(provider: AgentProvider) => void>();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly options: {
            database: Pick<CaxriDatabase, 'getAppState' | 'setAppState'>;
            logger: StructuredLogger;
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
        outcome: 'window_reset' | 'window_changed' | 'credits_available',
        key: string = provider,
    ): void {
        const now = this.now();
        const guard = this.guards.get(key);
        this.guards.delete(key);
        this.log(provider, outcome, {
            window: guard?.window ?? 'weekly',
            durationMs: now - (guard?.armedAt ?? now),
        });
        this.changed(provider);
    }

    /**
     * The guard as stored under `key`, bypassed or not, while its window lasts.
     */
    private armed(key: string): StoredGuard | undefined {
        const guard = this.guards.get(key);
        return guard && guard.resetsAt > this.now() ? guard : undefined;
    }

    /**
     * The 5-hour guard of the model group `model` belongs to, bypassed or not, while its window lasts.
     */
    private sessionGuard(
        provider: AgentProvider,
        model: string | undefined,
    ): [string, StoredGuard] | undefined {
        if (!model) return undefined;
        for (const [key, guard] of this.guards)
            if (
                guard.provider === provider &&
                guard.window === 'session' &&
                guard.resetsAt > this.now() &&
                isUsageQuotaGroupForModel(guard.group, model)
            )
                return [key, guard];
        return undefined;
    }

    /**
     * Arms the 5-hour guard of each model group a reading puts at `AGENT_SESSION_GUARD_PERCENT`, and lifts one whose
     * group now reads another window (issue #4339). Sticky for its window like the weekly guard: the reserve is what it
     * protects, so a later, lower reading of the same window keeps it.
     */
    private observeSessions(provider: AgentProvider, limit: Pick<UsageLimit, 'windows'>): void {
        const now = this.now();
        const atGuard = sessionGuardWindows(limit, now);
        for (const window of atGuard) {
            const key = guardKey(provider, window.group);
            const existing = this.armed(key);
            if (
                existing &&
                Math.abs(existing.resetsAt - window.resetsAt) < SAME_WINDOW_TOLERANCE_MS
            )
                continue;
            this.guards.set(key, {
                provider,
                window: 'session',
                group: window.group,
                usedPercent: window.usedPercent,
                resetsAt: window.resetsAt,
                armedAt: now,
                handoff: 'available',
            });
            this.log(provider, 'armed', {
                window: 'session',
                usedPercent: Math.floor(window.usedPercent),
                resetsInMs: Math.max(0, window.resetsAt - now),
            });
            this.changed(provider);
        }
        for (const reading of limit.windows) {
            const { group, resetsAt, scope } = reading;
            if (scope !== 'session' || group === undefined) continue;
            if (atGuard.some((window) => window.group === group)) continue;
            const key = guardKey(provider, group);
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

    private view(guard: StoredGuard): AgentUsageGuard {
        const { provider, window, group, usedPercent, resetsAt, handoff } = guard;
        return {
            provider,
            window,
            ...(group !== undefined && { group }),
            usedPercent,
            resetsAt,
            handoff,
        };
    }

    /**
     * One reading of the provider's plan windows, from any source: a transcript, `/usage`, or a live rate-limit event.
     * A reading without a weekly window says nothing about the guard.
     */
    observe(provider: AgentProvider, limit: Pick<UsageLimit, 'windows' | 'credits'>): void {
        this.readings.set(provider, limit.windows);
        this.observeSessions(provider, limit);
        const now = this.now();
        const existing = this.armed(provider);
        if (hasUsableCredits(limit.credits)) {
            if (existing) this.lift(provider, 'credits_available');
            return;
        }
        const window = weeklyUsageGuardWindow(limit, now);
        if (window) {
            if (
                existing &&
                Math.abs(existing.resetsAt - window.resetsAt) < SAME_WINDOW_TOLERANCE_MS
            )
                return;
            this.guards.set(provider, {
                provider,
                window: 'weekly',
                ...window,
                armedAt: now,
                handoff: 'available',
            });
            this.log(provider, 'armed', {
                window: 'weekly',
                usedPercent: Math.floor(window.usedPercent),
                resetsInMs: Math.max(0, window.resetsAt - now),
            });
            this.changed(provider);
            return;
        }
        const weekly = limit.windows.find((candidate) => candidate.scope === 'weekly');
        if (
            !existing ||
            !weekly?.resetsAt ||
            weekly.resetsAt <= now ||
            Math.abs(weekly.resetsAt - existing.resetsAt) < SAME_WINDOW_TOLERANCE_MS
        )
            return;
        // Another window below the guard. A later one means the account's week reset before the recorded time; an
        // earlier one can only be another account's week, after the user signed in to it.
        this.lift(
            provider,
            weekly.resetsAt > existing.resetsAt ? 'window_reset' : 'window_changed',
        );
    }

    /**
     * The account's weekly guard, unless bypassed.
     */
    current(provider: AgentProvider): AgentUsageGuard | undefined {
        const guard = this.armed(provider);
        if (!guard || guard.bypassed) return undefined;
        return this.view(guard);
    }

    /**
     * The guard a request on `model` meets: the account's weekly guard, or else the 5-hour guard of the model's group,
     * unless bypassed.
     */
    currentFor(provider: AgentProvider, model: string | undefined): AgentUsageGuard | undefined {
        const weekly = this.current(provider);
        if (weekly) return weekly;
        const session = this.sessionGuard(provider, model)?.[1];
        return session && !session.bypassed ? this.view(session) : undefined;
    }

    /**
     * The provider's latest plan windows from any reading, for the model a 5-hour guard card offers.
     */
    windows(provider: AgentProvider): UsageLimit['windows'] | undefined {
        return this.readings.get(provider);
    }

    /**
     * The hand-off document a Chat produced on this window's lease, if it is the Chat that spent it.
     */
    document(provider: AgentProvider, terminalId: string): AgentChatHandoff | undefined {
        const guard = this.guards.get(provider);
        return guard?.handoffTerminalId === terminalId ? guard.document : undefined;
    }

    /**
     * Refuses an ordinary model request while the provider's account is at the guard, with `USAGE_LIMITED` and the
     * reset time, so every Client and CLI caller can say when it lifts.
     */
    assertAdmitted(provider: AgentProvider, path: UsageGuardPath, model?: string): void {
        const guard = this.currentFor(provider, model);
        if (!guard) return;
        this.log(provider, 'refused', { window: guard.window, path });
        const name = agentProviderCatalog[provider].displayName;
        const percent = Math.floor(guard.usedPercent);
        throw new CaxriError(
            'USAGE_LIMITED',
            guard.window === 'session'
                ? `${name} ${guard.group ?? ''} 5-hour usage is at ${percent}%; new requests to these models are paused until the 5-hour limit resets`
                : `${name} weekly usage is at ${percent}%; new requests are paused until the weekly limit resets`,
            { provider, resetsAt: guard.resetsAt },
        );
    }

    /**
     * The user's "Continue anyway": admits every request of the provider's account for the rest of the guard's window.
     * The record stays, marked bypassed, so a later reading of the same window does not arm the guard again; a reading
     * of another window replaces it as usual.
     */
    bypass(provider: AgentProvider, model?: string): void {
        const weekly = this.armed(provider);
        const [key, guard] =
            weekly && !weekly.bypassed
                ? [provider, weekly]
                : (this.sessionGuard(provider, model) ?? [provider, weekly]);
        if (!guard || guard.bypassed) return;
        this.guards.set(key, { ...guard, bypassed: true });
        this.log(provider, 'bypassed', {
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
     * Spends the window's one hand-off lease for this Chat. Fails with `CONFLICT` once any Chat of the account spent
     * it, and when no guard is armed: a hand-off is only for a blocked Chat.
     */
    claimHandoff(provider: AgentProvider, terminalId: string): void {
        const guard = this.guards.get(provider);
        if (!guard || !this.current(provider))
            throw new CaxriError('CONFLICT', 'Usage is not at the weekly guard');
        if (guard.handoff !== 'available')
            throw new CaxriError(
                'CONFLICT',
                'The hand-off for this weekly window was already generated',
            );
        this.guards.set(provider, {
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
        const guard = this.guards.get(provider);
        if (guard?.handoffTerminalId !== terminalId) return;
        this.guards.set(provider, { ...guard, handoff: 'used', document });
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
