import type {
    AgentChatContinuationTarget,
    AgentChatUsageLimit,
    AgentProvider,
    AgentUsageGuard,
} from '@caxri/protocol';
import {
    AGENT_CHAT_AUTO_CONTINUE_MAX_ATTEMPTS,
    isCustomUsageGuardThreshold,
} from '@caxri/protocol';

import type { Translate } from '../../../i18n';
import { localizedDuration, localizedLimitReset } from '../../../lib/usage-format';
import { agentChatMessageTime } from '../transcript/agent-chat-time';

/**
 * The continuation control's default and its alternatives: the first provider that can take the work over is the split
 * button's leading half, and the menu lists every provider, the unavailable ones disabled with their reason, so the
 * user sees why an Agent they expected is missing.
 */
export function agentChatContinuationChoice(targets: readonly AgentChatContinuationTarget[]): {
    primary: AgentProvider | undefined;
    targets: readonly AgentChatContinuationTarget[];
} {
    return {
        primary: targets.find((target) => target.unavailable === undefined)?.provider,
        targets: targets.filter((target) => target.unavailable !== 'current'),
    };
}

/**
 * Why a provider cannot take the work over, as the menu's trailing text, or `undefined` when it can.
 */
export function agentChatContinuationUnavailableLabel(
    target: AgentChatContinuationTarget,
    now: number,
    t: Translate,
): string | undefined {
    switch (target.unavailable) {
        case undefined: {
            return undefined;
        }
        case 'usageLimited': {
            return target.resetsAt === undefined
                ? t('agentChat.usageLimit.unavailable.usageLimited')
                : t('agentChat.usageLimit.unavailable.usageLimitedUntil', {
                      reset: localizedLimitReset(target.resetsAt, now, t),
                  });
        }
        default: {
            return t(`agentChat.usageLimit.unavailable.${target.unavailable}`);
        }
    }
}

/**
 * The usage guard card's explanation: custom thresholds show the reserved share; the built-in weekly guard keeps its
 * rest for a hand-off; a grouped 5-hour guard keeps it for one compaction before switching models (issue #4339); a
 * grouped weekly guard offers switching models or allowing this Chat; and a used-up window has nothing left to keep.
 */
export function agentChatUsageGuardDetailKey(
    guard: Pick<AgentUsageGuard, 'usedPercent' | 'window'> &
        Partial<Pick<AgentUsageGuard, 'group' | 'provider' | 'thresholdPercent'>>,
):
    | 'agentChat.usageGuard.detail'
    | 'agentChat.usageGuard.sessionDetail'
    | 'agentChat.usageGuard.sessionDetailUsedUp'
    | 'agentChat.usageGuard.groupWeeklyDetail'
    | 'agentChat.usageGuard.providerSessionDetail'
    | 'agentChat.usageGuard.customDetail'
    | 'agentChat.usageGuard.customDetailUsedUp' {
    if (
        guard.provider !== undefined &&
        isCustomUsageGuardThreshold(guard.provider, guard.window, guard.thresholdPercent)
    )
        return guard.usedPercent >= 100
            ? 'agentChat.usageGuard.customDetailUsedUp'
            : 'agentChat.usageGuard.customDetail';
    if (guard.window !== 'session')
        return guard.group !== undefined
            ? 'agentChat.usageGuard.groupWeeklyDetail'
            : 'agentChat.usageGuard.detail';
    if (guard.usedPercent >= 100) return 'agentChat.usageGuard.sessionDetailUsedUp';
    return guard.group === undefined && guard.provider !== undefined
        ? 'agentChat.usageGuard.providerSessionDetail'
        : 'agentChat.usageGuard.sessionDetail';
}

/**
 * The failed turn's headline: which window the provider used up, or, for a turn Caxri's own usage guard stopped, which
 * window the guard protects (the account's weekly window, or a model group's 5-hour window, issue #4339).
 */
export function agentChatUsageLimitHeadline(
    limit: Pick<AgentChatUsageLimit, 'group' | 'trigger' | 'window'>,
    providerName: string,
    t: Translate,
): string {
    if (limit.trigger === 'usageGuard')
        return t(
            limit.window === 'session'
                ? 'agentChat.usageLimit.guardStoppedSession'
                : 'agentChat.usageLimit.guardStopped',
            { provider: providerName },
        );
    if (limit.window === 'session' && limit.group)
        return t('agentChat.usageLimit.sessionGroup', { group: limit.group });
    return t(`agentChat.usageLimit.${limit.window}`, { provider: providerName });
}

/**
 * The line a usage-limit notice shows about the Chat continuing on its own (issue #2220): when a wait continues, that
 * it already did, that the reset passed while the Chat could not continue, or why it never waited. `guardWindow` names
 * the window the usage guard that holds the wait back protects, for a wait the guard skipped.
 */
export function agentChatAutoContinueLabel(
    autoContinue: NonNullable<AgentChatUsageLimit['autoContinue']>,
    now: number,
    t: Translate,
    guardWindow: AgentUsageGuard['window'] = 'weekly',
): string {
    switch (autoContinue.status) {
        case 'waiting': {
            const ms = autoContinue.at - now;
            // Sweeps run every few seconds, so a passed time is only a moment before the continuation lands.
            if (ms < 60_000) return t('agentChat.usageLimit.auto.continuing');
            return t('agentChat.usageLimit.auto.waiting', {
                time: agentChatMessageTime(autoContinue.at, t.locale),
                duration: localizedDuration(ms, t),
            });
        }
        case 'continued': {
            return t('agentChat.usageLimit.auto.continued', {
                time: agentChatMessageTime(autoContinue.at, t.locale),
            });
        }
        case 'missed': {
            return t('agentChat.usageLimit.auto.missed');
        }
        case 'skipped': {
            const effectiveGuardWindow = autoContinue.guardWindow ?? guardWindow;
            if (effectiveGuardWindow === 'session' && autoContinue.reason === 'usageGuard')
                return t('agentChat.usageLimit.auto.skipped.sessionGuard');
            return t(`agentChat.usageLimit.auto.skipped.${autoContinue.reason}`, {
                count: AGENT_CHAT_AUTO_CONTINUE_MAX_ATTEMPTS,
            });
        }
    }
}
