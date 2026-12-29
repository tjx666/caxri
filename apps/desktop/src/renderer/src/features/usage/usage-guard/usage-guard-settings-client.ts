import type { AgentProvider, AgentUsageGuardSettings } from '@caxri/protocol';
import { defaultAgentUsageGuardSettings } from '@caxri/protocol';

import { translate } from '../../../i18n';
import { tryCommand } from '../../../stores/toasts';
import { applyFormEdit } from '../../settings/config-edit';
import { getSettings, updateSettings } from '../../settings/settings-client';

const settingsWriteQueue: { tail: Promise<void> } = { tail: Promise.resolve() };

async function waitAndRun(previous: Promise<void>, write: () => Promise<void>): Promise<void> {
    try {
        await previous;
    } catch {
        // Earlier write failures are already reported by `tryCommand`; keep subsequent writes flowing.
    }
    await write();
}

function serializeSettingsWrite(write: () => Promise<void>): Promise<void> {
    const next = waitAndRun(settingsWriteQueue.tail, write);
    settingsWriteQueue.tail = next;
    return next;
}

/**
 * Updates one usage guard threshold in `settings.jsonc` so inline editors outside the Settings dialog share the exact
 * same persisted source and immediate Server Core reconciliation. Writes are serialized so back-to-back field edits and
 * resets never overwrite each other from a stale `getSettings()` snapshot.
 */
export function saveProviderUsageGuardField(
    provider: AgentProvider,
    field: keyof AgentUsageGuardSettings,
    value: number | null,
): void {
    void tryCommand(translate('usage.limits.quick.saveFailed'), () =>
        serializeSettingsWrite(async () => {
            const { source } = await getSettings();
            await updateSettings({
                source: applyFormEdit(
                    source,
                    ['agents.providers', provider, 'usageGuard', field],
                    value,
                ),
            });
        }),
    );
}

/**
 * Restores both 5-hour and weekly usage guard thresholds of `provider` to shipped defaults.
 */
export function resetProviderUsageGuard(provider: AgentProvider): void {
    const defaults = defaultAgentUsageGuardSettings(provider);
    void tryCommand(translate('usage.limits.quick.saveFailed'), () =>
        serializeSettingsWrite(async () => {
            const { source } = await getSettings();
            let next = applyFormEdit(
                source,
                ['agents.providers', provider, 'usageGuard', 'fiveHourMaxPercent'],
                defaults.fiveHourMaxPercent,
            );
            next = applyFormEdit(
                next,
                ['agents.providers', provider, 'usageGuard', 'weeklyMaxPercent'],
                defaults.weeklyMaxPercent,
            );
            await updateSettings({ source: next });
        }),
    );
}
