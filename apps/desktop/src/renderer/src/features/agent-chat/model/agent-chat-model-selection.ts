import type {
    AgentChatModel,
    AgentChatModelRequest,
    AgentChatSnapshot,
    AgentUsageGuardSettings,
    UsageLimit,
} from '@caxri/protocol';
import {
    agentChatEffortLabel,
    currentLimitWindows,
    isUsageQuotaGroupForModel,
    isWeeklyLimitWindow,
    LIMIT_WARNING_PERCENT,
    remainingLimitPercent,
    usageGuardThresholdForWindow,
    windowPaceShortfall,
} from '@caxri/protocol';

import type { Translate } from '../../../i18n';
import { translate } from '../../../i18n';
import {
    localizedLimitReset,
    localizedLimitWindowName,
    localizedPaceSummary,
    localizedShortLimitWindowName,
} from '../../../lib/usage-format';
import { usageWindowGuardScope } from '../../usage/usage-guard/usage-guard-values';

export { agentChatMenuModel } from '@caxri/protocol';

/**
 * The toast title for a failed switch, naming what the user tried to change.
 */
export function agentChatConfigureFailureMessage(change: AgentChatModelRequest): string {
    if (change.model !== undefined) return translate('agentChat.model.switchModelFailed');
    if (change.effort !== undefined) return translate('agentChat.model.switchEffortFailed');
    if (change.fast !== undefined)
        return translate(
            change.fast ? 'agentChat.model.fastOnFailed' : 'agentChat.model.fastOffFailed',
        );
    return translate(
        change.ultracode
            ? 'agentChat.model.ultracodeOnFailed'
            : 'agentChat.model.ultracodeOffFailed',
    );
}

/**
 * Whether the menu offers the Fast mode toggle: the provider reports Fast mode for this Chat and the model the menu
 * checks lists it.
 */
export function isAgentChatFastOffered(
    snapshot: Pick<AgentChatSnapshot, 'fast'>,
    model: AgentChatModel | undefined,
): boolean {
    return snapshot.fast !== undefined && model?.fast !== undefined;
}

/**
 * The trigger's visible model and effort words plus its accessible name. `agentChatModelLabel` names an unreported
 * model "Default"; a listed model's name is the provider's own and stays as reported.
 */
export function agentChatModelTriggerText(
    t: Translate,
    snapshot: Pick<AgentChatSnapshot, 'effort' | 'fast' | 'model' | 'ultracode'> | undefined,
    label: { model: string; effort?: string },
): { modelName: string; effortName: string | undefined; ariaLabel: string } {
    const modelName = snapshot?.model ? label.model : t('agentChat.model.default');
    const effortName =
        label.effort && snapshot?.effort ? agentChatEffortLabel(snapshot.effort, t) : label.effort;
    const ariaLabel = [
        t('agentChat.model.triggerLabel', { model: modelName }),
        effortName ? t('agentChat.model.triggerEffort', { effort: effortName }) : '',
        snapshot?.ultracode ? t('agentChat.model.triggerUltracode') : '',
        snapshot?.fast ? t('agentChat.model.triggerFast') : '',
    ].join('');
    return { modelName, effortName, ariaLabel };
}

/**
 * Which face the picker's popover shows: the effort panel (the slider with the mode toggles above it), or the model
 * list it opens from the model name.
 */
export type AgentChatModelPickerView = 'effort' | 'models';

/**
 * The face the picker opens on. A model without effort control and without a mode toggle has nothing for the effort
 * panel to set (Grok Build's models), so the picker goes straight to the model list.
 */
export function agentChatPickerOpeningView(
    model: AgentChatModel | undefined,
    hasModes: boolean,
): AgentChatModelPickerView {
    return hasModes || (model?.efforts.length ?? 0) > 0 ? 'effort' : 'models';
}

/**
 * The slider stop the effort sits on. An effort the model does not list (a provider that reported an unlisted level)
 * sits on the model's default, else the lowest stop, so the thumb never falls off the track.
 */
export function agentChatEffortStop(model: AgentChatModel, effort: string | undefined): number {
    const index = effort === undefined ? -1 : model.efforts.indexOf(effort);
    if (index !== -1) return index;
    const fallback = model.defaultEffort ? model.efforts.indexOf(model.defaultEffort) : -1;
    return Math.max(fallback, 0);
}

/**
 * Compact quota badge attached to one model group in the model list for providers that split limits across independent
 * pools (Antigravity's `Gemini` and `Claude & GPT`).
 */
export interface ModelQuotaGroupBadge {
    group: string;
    /**
     * Short inline label beside the group header (`wk 58% left`, `本周剩 58%`).
     */
    label: string;
    /**
     * Detailed tooltip naming the window, remaining share, reset countdown, and pace projection when ahead of pace.
     */
    tooltip: string;
    isWarning: boolean;
}

/**
 * One section of the model list: either a quota-backed group (with its pool badge) or an ungrouped list of models.
 */
export interface ModelListSection {
    key: string;
    groupLabel?: string;
    quota?: ModelQuotaGroupBadge;
    models: AgentChatModel[];
}

function isModelInGroup(model: AgentChatModel, group: string): boolean {
    return (
        isUsageQuotaGroupForModel(group, model.id) ||
        isUsageQuotaGroupForModel(group, model.resolvedId) ||
        isUsageQuotaGroupForModel(group, model.displayName)
    );
}

function buildGroupQuotaBadge(
    group: string,
    windows: ReadonlyArray<UsageLimit['windows'][number]>,
    now: number,
    t: Translate,
    usageGuard?: AgentUsageGuardSettings,
): ModelQuotaGroupBadge | undefined {
    // Prefer the weekly window (the real pool bottleneck), falling back to the most constrained window in the group.
    const primary =
        windows.find(isWeeklyLimitWindow) ??
        windows.toSorted((a, b) => b.usedPercent - a.usedPercent).at(0);
    if (!primary) return undefined;
    const percent = remainingLimitPercent(primary.usedPercent);
    const shortfall = windowPaceShortfall(primary, now);
    const scope = usageWindowGuardScope(primary);
    const customCap = scope && usageGuard ? usageGuardThresholdForWindow(usageGuard, scope) : null;
    const isWarning =
        Math.round(primary.usedPercent) >= LIMIT_WARNING_PERCENT ||
        (customCap !== null && primary.usedPercent >= customCap) ||
        shortfall !== undefined;
    const label = t('agentChat.model.quotaLeft', {
        percent,
        window: localizedShortLimitWindowName(primary.windowMinutes, t),
    });
    const windowName = localizedLimitWindowName(primary.windowMinutes, t);
    const baseTooltip =
        primary.resetsAt === undefined
            ? t('agentChat.model.quotaTooltipNoReset', { percent, window: windowName })
            : t('agentChat.model.quotaTooltip', {
                  percent,
                  reset: localizedLimitReset(primary.resetsAt, now, t),
                  window: windowName,
              });
    const tooltip = shortfall
        ? `${baseTooltip} · ${localizedPaceSummary(shortfall, t)}`
        : baseTooltip;
    return { group, label, tooltip, isWarning };
}

/**
 * Partitions models by quota pool when the provider reports at least two live named quota groups (such as Antigravity's
 * `Gemini` and `Claude & GPT`), so the user sees each pool's remaining quota right beside its models before switching.
 * Providers without grouped limits return a single flat section, leaving their picker unchanged.
 */
export function groupModelsByQuota(
    models: readonly AgentChatModel[],
    limit: UsageLimit | undefined,
    now: number,
    t: Translate,
    usageGuard?: AgentUsageGuardSettings,
): ModelListSection[] {
    const live = currentLimitWindows(limit, now);
    const windowsByGroup = new Map<string, Array<UsageLimit['windows'][number]>>();
    for (const window of live) {
        if (!window.group) continue;
        const bucket = windowsByGroup.get(window.group);
        if (bucket) bucket.push(window);
        else windowsByGroup.set(window.group, [window]);
    }
    if (windowsByGroup.size < 2) {
        return [{ key: 'all', models: [...models] }];
    }
    const groups = windowsByGroup.keys().toArray();
    const buckets = new Map<string, AgentChatModel[]>(groups.map((group) => [group, []]));
    const unmatched: AgentChatModel[] = [];
    for (const model of models) {
        const matched = groups.find((group) => isModelInGroup(model, group));
        if (matched) buckets.get(matched)?.push(model);
        else unmatched.push(model);
    }
    const sections: ModelListSection[] = [];
    for (const group of groups) {
        const groupModels = buckets.get(group) ?? [];
        if (groupModels.length === 0) continue;
        sections.push({
            key: `group:${group}`,
            groupLabel: group,
            quota: buildGroupQuotaBadge(group, windowsByGroup.get(group) ?? [], now, t, usageGuard),
            models: groupModels,
        });
    }
    if (sections.length === 0) {
        return [{ key: 'all', models: [...models] }];
    }
    if (unmatched.length > 0) {
        sections.push({
            key: 'group:other',
            groupLabel: t('agentChat.model.otherModels'),
            models: unmatched,
        });
    }
    return sections;
}
