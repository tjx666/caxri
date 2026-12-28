import type {
    AgentChatActivity,
    AgentChatPlan,
    AgentChatPlanProgress,
    AgentChatSnapshot,
    AgentChatTask,
} from '@caxri/protocol';
import { agentChatPlanProgress, agentChatTaskStrip, hasAgentChatTaskFailed } from '@caxri/protocol';

import type { Translate } from '../../../../i18n';

/**
 * The composer strip's Background work section.
 */
export interface AgentChatBackgroundWork {
    /**
     * Running tasks in start order.
     */
    running: AgentChatTask[];
    /**
     * Failures that settled after the latest finished turn and have not been dismissed, most recent first: listed
     * before running tasks so a post-turn failure is never buried.
     */
    failed: AgentChatTask[];
}

/**
 * The composer strip's Plan section.
 */
export interface AgentChatPlanSection {
    plan: AgentChatPlan;
    progress: AgentChatPlanProgress;
}

/**
 * When the latest turn started.
 */
export function agentChatLatestTurnStart(
    snapshot: Pick<AgentChatSnapshot, 'turns'> | undefined,
): number | undefined {
    return snapshot?.turns.at(-1)?.startedAt;
}

/**
 * When the latest finished turn ended, or `undefined` while it is still running or lacks a start timestamp. Only
 * background task failures that settle after this point stay unseen: in-turn failures are handled by the running turn,
 * and starting a new turn clears earlier idle failures.
 */
export function agentChatLatestTurnEnd(
    snapshot: Pick<AgentChatSnapshot, 'turns'> | undefined,
): number | undefined {
    const latest = snapshot?.turns.at(-1);
    if (!latest || latest.status === 'running' || latest.startedAt === undefined) return undefined;
    return latest.durationMs !== undefined
        ? latest.startedAt + latest.durationMs
        : latest.startedAt;
}

/**
 * The tasks of the Background work list above the composer, or `undefined` for none. It shows while anything runs or
 * while idle with a task failure that settled after the latest finished turn, so post-turn failures are not lost.
 * Failures during an active turn (or compaction) stay out of the strip because the Agent observes them in-turn, and
 * starting a new turn clears earlier failures. Once the last task ends and every post-turn failure is dismissed or
 * superseded, the section leaves.
 */
export function agentChatBackgroundWork({
    isTurnActive = false,
    latestTurnEndedAt,
    seenFailureIds,
    tasks,
}: {
    isTurnActive?: boolean;
    latestTurnEndedAt: number | undefined;
    seenFailureIds: ReadonlySet<string>;
    tasks: readonly AgentChatTask[] | undefined;
}): AgentChatBackgroundWork | undefined {
    const { running, ended: allEnded } = agentChatTaskStrip(tasks);
    const isUnseenFailure = (task: AgentChatTask): boolean =>
        !isTurnActive &&
        hasAgentChatTaskFailed(task) &&
        !seenFailureIds.has(task.id) &&
        (latestTurnEndedAt === undefined || (task.endedAt ?? 0) > latestTurnEndedAt);
    const failed = allEnded.filter((task) => isUnseenFailure(task));
    if (running.length === 0 && failed.length === 0) return undefined;
    return { running, failed };
}

/**
 * The Plan section above the composer, or `undefined` for none: the latest plan while the Chat is busy, and after the
 * turn only while it is unfinished, so a finished plan leaves with its turn.
 */
export function agentChatPlanSection({
    activity,
    plan,
}: {
    activity: AgentChatActivity | undefined;
    plan: AgentChatPlan | undefined;
}): AgentChatPlanSection | undefined {
    if (!plan || plan.steps.length === 0) return undefined;
    const progress = agentChatPlanProgress(plan);
    if (
        !activity &&
        progress.failed === 0 &&
        progress.completed + progress.skipped >= progress.total
    )
        return undefined;
    return { plan, progress };
}

/**
 * The Plan section header's accessible name: how far the plan got, and the step in progress when there is one.
 */
export function agentChatPlanProgressLabel(progress: AgentChatPlanProgress, t: Translate): string {
    const { completed, current, total } = progress;
    return current
        ? t('agentChat.plan.progressWithCurrent', { completed, current, total })
        : t('agentChat.plan.progress', { completed, total });
}

/**
 * The Background work header's counts (`1 running · 2 failed`), which its polite live region also announces, so a task
 * failing in the background is heard rather than only drawn. Ticking elapsed times never are.
 */
export function agentChatBackgroundWorkCounts(
    work: AgentChatBackgroundWork,
    t: Translate,
): string[] {
    return [
        work.running.length > 0 &&
            t('agentChat.tasks.runningCount', { count: work.running.length }),
        work.failed.length > 0 && t('agentChat.tasks.failedCount', { count: work.failed.length }),
    ].filter((part): part is string => typeof part === 'string');
}
