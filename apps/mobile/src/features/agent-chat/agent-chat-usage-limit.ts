import type { AgentChatUsageLimit, AgentUsageGuard, AppLocale } from '@caxri/protocol';
import {
    AGENT_CHAT_AUTO_CONTINUE_MAX_ATTEMPTS,
    isCustomUsageGuardThreshold,
} from '@caxri/protocol';

import type { Translate } from '../../i18n';
import { resetClockTime } from '../agent-usage/agent-usage-model';
import { resetText } from './agent-chat-plan-limits';

type AutoContinue = NonNullable<AgentChatUsageLimit['autoContinue']>;

const HOUR_MS = 3_600_000;

/**
 * A failed turn's headline: which window the provider used up, in Desktop's words, or, for a turn Caxri's own usage
 * guard stopped, which window the guard protects (the weekly window, or a model group's 5-hour window, issue #4339).
 */
export const agentChatUsageLimitHeadline = (
    limit: Pick<AgentChatUsageLimit, 'group' | 'trigger' | 'window'>,
    providerName: string,
    t: Translate,
): string => {
    if (limit.trigger === 'usageGuard')
        return t(
            limit.window === 'session'
                ? 'chat.usageLimit.guardStoppedSession'
                : 'chat.usageLimit.guardStopped',
            { provider: providerName },
        );
    if (limit.window === 'session' && limit.group)
        return t('chat.usageLimit.sessionGroup', { group: limit.group });
    return t(`chat.usageLimit.${limit.window}`, { provider: providerName });
};

/**
 * The usage guard card's explanation, as on Desktop: custom thresholds name the reserved share, the built-in weekly
 * guard keeps its rest for a hand-off, a grouped 5-hour guard keeps it for one compaction before switching models
 * (issue #4339), a grouped weekly guard offers switching models or allowing this Chat, and a used-up window has nothing
 * left to keep.
 */
export const agentChatUsageGuardDetailKey = (
    guard: Pick<AgentUsageGuard, 'usedPercent' | 'window'> &
        Partial<Pick<AgentUsageGuard, 'group' | 'provider' | 'thresholdPercent'>>,
):
    | 'chat.usageGuard.detail'
    | 'chat.usageGuard.sessionDetail'
    | 'chat.usageGuard.sessionDetailUsedUp'
    | 'chat.usageGuard.groupWeeklyDetail'
    | 'chat.usageGuard.providerSessionDetail'
    | 'chat.usageGuard.customDetail'
    | 'chat.usageGuard.customDetailUsedUp' => {
    if (
        guard.provider !== undefined &&
        isCustomUsageGuardThreshold(guard.provider, guard.window, guard.thresholdPercent)
    )
        return guard.usedPercent >= 100
            ? 'chat.usageGuard.customDetailUsedUp'
            : 'chat.usageGuard.customDetail';
    if (guard.window !== 'session')
        return guard.group !== undefined
            ? 'chat.usageGuard.groupWeeklyDetail'
            : 'chat.usageGuard.detail';
    if (guard.usedPercent >= 100) return 'chat.usageGuard.sessionDetailUsedUp';
    return guard.group === undefined && guard.provider !== undefined
        ? 'chat.usageGuard.providerSessionDetail'
        : 'chat.usageGuard.sessionDetail';
};

/**
 * `Resets in 3h 20m`, or nothing when the provider reported no reset time or the reset already passed (a lasting
 * "resets now" on an old notice reads as if the limit were still in force).
 */
export const agentChatUsageLimitReset = (
    limit: Pick<AgentChatUsageLimit, 'resetsAt'>,
    now: number,
    t: Translate,
): string | undefined =>
    limit.resetsAt === undefined || limit.resetsAt <= now
        ? undefined
        : resetText(limit.resetsAt, now, t);

/**
 * The line about the Chat continuing on its own once its limit resets: when it continues, that it did, that the reset
 * passed, or why it never waited. Mirrors Desktop's `agentChatAutoContinueLabel`, including `guardWindow`, the window
 * of the usage guard that holds the wait back.
 */
export const agentChatAutoContinueLabel = (
    autoContinue: AutoContinue,
    now: number,
    locale: AppLocale,
    t: Translate,
    guardWindow: AgentUsageGuard['window'] = 'weekly',
): string => {
    switch (autoContinue.status) {
        case 'waiting': {
            const ms = autoContinue.at - now;
            // Sweeps run every few seconds, so a passed time is only a moment before the continuation lands.
            if (ms < 60_000) return t('chat.usageLimit.auto.continuing');
            const minutes = Math.round(ms / 60_000);
            const hours = Math.floor(minutes / 60);
            return t('chat.usageLimit.auto.waiting', {
                duration:
                    ms >= 24 * HOUR_MS
                        ? t('chat.usageGuard.resetDays', {
                              days: Math.floor(hours / 24),
                              hours: hours % 24,
                          })
                        : t('chat.usageGuard.resetHours', { hours, minutes: minutes % 60 }),
                time: resetClockTime(autoContinue.at, now, locale),
            });
        }
        case 'continued': {
            return t('chat.usageLimit.auto.continued', {
                time: resetClockTime(autoContinue.at, autoContinue.at, locale),
            });
        }
        case 'missed': {
            return t('chat.usageLimit.auto.missed');
        }
        case 'skipped': {
            const effectiveGuardWindow = autoContinue.guardWindow ?? guardWindow;
            if (effectiveGuardWindow === 'session' && autoContinue.reason === 'usageGuard')
                return t('chat.usageLimit.auto.sessionGuard');
            return t(`chat.usageLimit.auto.${autoContinue.reason}`, {
                count: AGENT_CHAT_AUTO_CONTINUE_MAX_ATTEMPTS,
            });
        }
    }
};
