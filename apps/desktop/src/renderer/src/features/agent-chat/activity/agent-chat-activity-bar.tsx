import { useEffect, useState } from 'react';

import type { AgentChatActivity } from '@caxri/protocol';
import { Info } from 'lucide-react';
import { domMax, LazyMotion, MotionConfig } from 'motion/react';

import { useShouldReduceMotion } from '../../../hooks/use-should-reduce-motion';
import { useTranslation } from '../../../i18n';
import { useIsAgentChatStopping } from '../hooks/use-agent-chat-stop';
import { AgentChatStatusRow } from './status-row/agent-chat-status-row';

/**
 * How long a Chat loads its conversation or starts its Agent before the status row says it is slow. Normal startup
 * stays quiet, and messages sent while starting already show an inline waiting caption beneath the pending bubble.
 */
const SLOW_STARTING_ROW_DELAY_MS = 6_000;

/**
 * Timestamp when `key` began staying defined, published only after `delayMs` has elapsed so slow startup rows show live
 * elapsed time from the start of the wait rather than remaining blank or resetting to 0s.
 */
function useSlowStartingSince(key: string | undefined, delayMs: number): number | undefined {
    const [lasted, setLasted] = useState<{ key: string; startedAt: number }>();
    useEffect(() => {
        if (key === undefined) return;
        const startedAt = Date.now();
        const timer = setTimeout(() => setLasted({ key, startedAt }), delayMs);
        return () => clearTimeout(timer);
    }, [delayMs, key]);
    return key !== undefined && lasted?.key === key ? lasted.startedAt : undefined;
}

function resolveActivityBarDisplay(
    activity: AgentChatActivity | undefined,
    startingStartedAt: number | undefined,
    isStopping: boolean,
    stoppingText: string,
): {
    activityText: string | undefined;
    rowActivity: Exclude<AgentChatActivity, { kind: 'waiting' }> | undefined;
} {
    if (!activity) return { activityText: undefined, rowActivity: undefined };
    if (activity.kind === 'starting') {
        const startingActivity =
            startingStartedAt === undefined
                ? undefined
                : {
                      kind: 'starting' as const,
                      startedAt: activity.startedAt ?? startingStartedAt,
                      text: activity.slowText ?? activity.text,
                  };
        return { activityText: startingActivity?.text, rowActivity: startingActivity };
    }
    return {
        activityText: isStopping ? stoppingText : activity.text,
        rowActivity: activity.kind === 'waiting' ? undefined : activity,
    };
}

/**
 * The composer strip's status rows: the status row (`AgentChatStatusRow`) while the Chat starts, works, or compacts,
 * and a `notice` row (why Enter did not send, or that a second Enter sends an unmatched `/` draft as text) while one
 * lasts, so a refused Enter is never silent. The strip sits on top of the card rather than inside it, so the Chat's
 * state never reads as part of what the user is typing. A turn waiting on the user shows no row: its request card right
 * above already says so. The polite live region stays mounted so transitions between starting, working, and waiting are
 * announced, while the ticking time and figures never are. The row appears and leaves at once: an unfolding and folding
 * row pushed the transcript up and back down whenever a turn started or ended. Motion inside the row (the verb swap)
 * honors the system's reduced-motion preference: positions and sizes snap while fades remain.
 */
export function AgentChatActivityBar({
    activity,
    isInGoalRow,
    notice,
    terminalId,
    turnId,
}: {
    activity: AgentChatActivity | undefined;
    /**
     * Whether the goal row shows the turn's work (`agentChatLiveGoalActivity`), so this row stays out of the strip
     * while its live region still announces the work.
     */
    isInGoalRow: boolean;
    /**
     * A short-lived composer message (`useAgentChatComposerNotice`), or a hint that lasts while its draft does.
     */
    notice: string | undefined;
    /**
     * The Chat Terminal, whose pending Stop turns the row into `Stopping…`.
     */
    terminalId: string;
    /**
     * The running turn, which seeds Buddy's rare party hat so it stays on for the whole turn.
     */
    turnId: string | undefined;
}) {
    const { t } = useTranslation();
    const isStopping = useIsAgentChatStopping(terminalId, turnId) && activity?.kind === 'working';
    const isReducedMotion = useShouldReduceMotion();
    const startingStartedAt = useSlowStartingSince(
        activity?.kind === 'starting' ? terminalId : undefined,
        SLOW_STARTING_ROW_DELAY_MS,
    );
    const { activityText, rowActivity } = resolveActivityBarDisplay(
        activity,
        startingStartedAt,
        isStopping,
        t('agentChat.activity.stopping'),
    );
    return (
        <LazyMotion strict features={domMax}>
            <MotionConfig reducedMotion={isReducedMotion ? 'always' : 'never'}>
                <span aria-live="polite" className="sr-only" role="status">
                    {notice ?? activityText}
                </span>
                {rowActivity && !isInGoalRow && (
                    <div
                        className="border-0 border-b border-solid border-border"
                        data-agent-chat-composer-strip-row=""
                    >
                        <AgentChatStatusRow
                            activity={rowActivity}
                            isStopping={isStopping}
                            turnId={turnId}
                        />
                    </div>
                )}
            </MotionConfig>
            {notice && (
                <div
                    aria-hidden="true"
                    className="flex h-8 items-center gap-2 border-0 border-b border-solid border-border px-3 text-[12px] text-muted"
                    data-agent-chat-composer-strip-row=""
                >
                    <Info className="size-3.5 shrink-0" />
                    <span className="min-w-0 truncate">{notice}</span>
                </div>
            )}
        </LazyMotion>
    );
}
