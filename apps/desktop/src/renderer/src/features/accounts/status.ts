import type {
    AgentProvider,
    AgentUsageGuardSettings,
    AppSettings,
    UsageLimit,
} from '@caxri/protocol';
import {
    agentProviderIds,
    currentLimitWindows,
    defaultAgentUsageGuardSettings,
    isResetCreditExpiringSoon,
    LIMIT_WARNING_PERCENT,
    usageGuardThresholdForWindow,
} from '@caxri/protocol';

import type { AgentReadiness, AgentReadinessIssue } from '../terminal/new-terminal-agent';
import { usageWindowGuardScope } from '../usage/usage-guard/usage-guard-values';

/**
 * Partitioned provider list for the Accounts overview: active/installed/signed-out providers sit in the primary grid,
 * while explicitly missing CLIs without observed limits move to the compact "Not installed" card below.
 */
export interface PartitionedAccountProviders {
    active: AgentProvider[];
    uninstalled: AgentProvider[];
}

/**
 * High-signal Rail warning surfaced only when a provider's active quota window hits the warning/guard ceiling or a
 * banked reset credit is close to expiring. Intentionally excludes soft pace notes and `needsSignIn` so the persistent
 * Rail never causes alert fatigue or triggers background CLI sign-in probes.
 */
export interface AccountsQuotaWarning {
    kind: 'limit' | 'resetCredit';
    provider: AgentProvider;
}

/**
 * Splits providers into Tier 1 (installed, signed out, or carrying an observed limit snapshot) and Tier 2 (missing CLI
 * with no observed limits). Before availability resolves, every provider stays in Tier 1 so cards never jump downward
 * before the first answer arrives.
 */
export function partitionAccountProviders(
    readiness: AgentReadiness,
    limitsByProvider: ReadonlyMap<AgentProvider, UsageLimit>,
): PartitionedAccountProviders {
    const active: AgentProvider[] = [];
    const uninstalled: AgentProvider[] = [];
    for (const provider of agentProviderIds) {
        const issue: AgentReadinessIssue | undefined = readiness.get(provider);
        const hasLimit = limitsByProvider.has(provider);
        if (issue === 'notInstalled' && !hasLimit) uninstalled.push(provider);
        else active.push(provider);
    }
    return { active, uninstalled };
}

/**
 * True when an un-reset quota window has reached either the shared warning ceiling (`90%`) or the user's configured
 * Usage Guard cap.
 */
function isNearlySpentLimitWindow(
    window: Pick<UsageLimit['windows'][number], 'scope' | 'usedPercent' | 'windowMinutes'>,
    usageGuard?: AgentUsageGuardSettings,
): boolean {
    if (Math.round(window.usedPercent) >= LIMIT_WARNING_PERCENT) return true;
    if (!usageGuard) return false;
    const scope = usageWindowGuardScope(window);
    const threshold = scope ? usageGuardThresholdForWindow(usageGuard, scope) : null;
    return threshold !== null && window.usedPercent >= threshold;
}

/**
 * Returns the highest-priority quota warning across observed provider limits, preferring low/exhausted windows over
 * expiring reset credits so the Rail tooltip names the most urgent constraint first.
 */
export function accountsQuotaWarning(
    limits: readonly UsageLimit[] | undefined,
    providerSettings: AppSettings['agents.providers'] | undefined,
    now: number,
): AccountsQuotaWarning | undefined {
    if (!limits || limits.length === 0) return undefined;
    let expiringCredit: AccountsQuotaWarning | undefined;
    for (const limit of limits) {
        const usageGuard =
            providerSettings?.[limit.provider].usageGuard ??
            defaultAgentUsageGuardSettings(limit.provider);
        const hasLowWindow = currentLimitWindows(limit, now).some((window) =>
            isNearlySpentLimitWindow(window, usageGuard),
        );
        if (hasLowWindow) return { kind: 'limit', provider: limit.provider };
        if (!expiringCredit && isResetCreditExpiringSoon(limit, now)) {
            expiringCredit = { kind: 'resetCredit', provider: limit.provider };
        }
    }
    return expiringCredit;
}

/**
 * Whether the Claude 5-hour window keeper card should render below the provider cards. Shown only when Claude is
 * installed and not explicitly reported signed out, so the overview never duplicates a "signed out" warning beside
 * Claude's own card.
 */
export function shouldShowClaudeWindowsSection(readiness: AgentReadiness): boolean {
    const issue = readiness.get('claude');
    return issue !== 'notInstalled' && issue !== 'signInRequired';
}
