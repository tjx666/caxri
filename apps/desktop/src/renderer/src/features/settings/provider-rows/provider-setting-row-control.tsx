import type { ReactNode } from 'react';

import type { AgentHookHealthMap, AgentSkillHealth, AppSettings } from '@caxri/protocol';
import { agentProviderCatalog, hasProviderAutonomy } from '@caxri/protocol';

import { FieldDescription } from '../../../components/ui/field';
import { Input } from '../../../components/ui/input';
import { Switch } from '../../../components/ui/switch';
import type { Translate } from '../../../i18n';
import { useTranslation } from '../../../i18n';
import { AgentActionSettingsEditor } from '../agent-action-settings-editor';
import { ChatDefaultsForm } from '../chat-defaults/chat-defaults-form';
import { LaunchArgumentsField } from '../launch-arguments-field';
import { hookHealthCaption, hookHealthTone, isHookAdapterAvailable } from '../provider-health';
import { ProviderRecoveryEditor } from '../provider-recovery-editor';
import { ProviderSkillHealth } from '../provider-skill-health';
import { SettingRowChrome } from '../setting-row-chrome';
import { isFullWidthRow } from '../setting-row-layout';
import type { SettingRowBinding } from '../setting-row-source';
import type { SettingRowDescriptor } from '../settings-registry';
import type { SettingsValueContext } from '../settings-values';
import {
    isRowModified,
    isRowResettable,
    withProviderAutonomyField,
    withProviderField,
} from '../settings-values';
import { ProviderUsageGuardEditor } from '../usage-guard/provider-usage-guard-editor';

export type ProviderRowBinding = Extract<SettingRowBinding, { type: `provider-${string}` }>;

interface RowControlResult {
    control: ReactNode;
    status?: ReactNode;
    isStatusFirst?: boolean;
    toggle?: ReactNode;
    labelFor?: string;
}

/**
 * Renders the control for any `provider-*` Settings row binding, extracted from `setting-row.tsx` so provider-specific
 * forms stay grouped apart from generic settings chrome.
 */
function providerRowControl(
    t: Translate,
    {
        agentHookHealth,
        agentSkillHealth,
        binding,
        controlId,
        onFieldChange,
        settings,
    }: {
        agentHookHealth?: AgentHookHealthMap;
        agentSkillHealth?: AgentSkillHealth;
        binding: ProviderRowBinding;
        controlId: string;
        onFieldChange: <K extends keyof AppSettings>(
            key: K,
            value: AppSettings[K],
            member?: string,
        ) => void;
        settings: AppSettings;
    },
): RowControlResult {
    switch (binding.type) {
        case 'provider-toggle': {
            const providerName = agentProviderCatalog[binding.provider].displayName;
            const providerSettings = settings['agents.providers'][binding.provider];
            const supported =
                binding.field === 'hooks' ||
                agentProviderCatalog[binding.provider].capabilities[binding.field];
            const isEnabled = supported && providerSettings[binding.field].enabled;
            // A stored `true` for an adapter this platform cannot run is a preference, not a state. The switch shows
            // what is actually in force; the caption under it says why.
            const isAvailable =
                binding.field !== 'hooks' ||
                isHookAdapterAvailable(agentHookHealth?.[binding.provider]);
            const status =
                binding.field === 'hooks' ? (
                    <FieldDescription
                        role="status"
                        tone={hookHealthTone(isEnabled, agentHookHealth?.[binding.provider])}
                    >
                        {hookHealthCaption(t, isEnabled, agentHookHealth?.[binding.provider])}
                    </FieldDescription>
                ) : !supported ? (
                    <FieldDescription>
                        {t('settings.row.providerMessaging.unavailable', {
                            provider: providerName,
                        })}
                    </FieldDescription>
                ) : undefined;
            const label = t(
                binding.field === 'hooks'
                    ? 'settings.row.providerHooks.label'
                    : 'settings.row.providerMessaging.label',
                { provider: providerName },
            );
            return {
                labelFor: controlId,
                status,
                isStatusFirst: binding.field === 'messaging' && !supported,
                control: (
                    <Switch
                        id={controlId}
                        aria-label={label}
                        checked={isEnabled && isAvailable}
                        disabled={!supported || !isAvailable}
                        className="mt-0.5"
                        onCheckedChange={(checked) =>
                            onFieldChange(
                                'agents.providers',
                                withProviderField(settings, binding.provider, {
                                    [binding.field]: { enabled: checked },
                                }),
                            )
                        }
                    />
                ),
            };
        }
        case 'provider-autonomy': {
            const providerName = agentProviderCatalog[binding.provider].displayName;
            const launch = settings['agents.providers'][binding.provider].launch;
            return {
                labelFor: controlId,
                control: (
                    <Switch
                        id={controlId}
                        aria-label={t('settings.row.providerAutonomy.label', {
                            provider: providerName,
                        })}
                        checked={hasProviderAutonomy(launch.args, binding.provider)}
                        className="mt-0.5"
                        onCheckedChange={(checked) =>
                            onFieldChange(
                                'agents.providers',
                                withProviderAutonomyField(settings, binding.provider, checked),
                            )
                        }
                    />
                ),
            };
        }
        case 'provider-launch': {
            const providerName = agentProviderCatalog[binding.provider].displayName;
            const launch = settings['agents.providers'][binding.provider].launch;
            if (binding.field === 'executable')
                return {
                    labelFor: controlId,
                    control: (
                        <Input
                            id={controlId}
                            aria-label={t('settings.row.providerExecutable.label', {
                                provider: providerName,
                            })}
                            className="bg-background text-foreground"
                            value={launch.executable}
                            onChange={(event) =>
                                onFieldChange(
                                    'agents.providers',
                                    withProviderField(settings, binding.provider, {
                                        launch: { ...launch, executable: event.target.value },
                                    }),
                                )
                            }
                        />
                    ),
                };
            return {
                labelFor: controlId,
                control: (
                    <LaunchArgumentsField
                        id={controlId}
                        label={t('settings.row.providerArgs.label', { provider: providerName })}
                        args={launch.args}
                        onChange={(arguments_) =>
                            onFieldChange(
                                'agents.providers',
                                withProviderField(settings, binding.provider, {
                                    launch: { ...launch, args: arguments_ },
                                }),
                            )
                        }
                    />
                ),
            };
        }
        case 'provider-recovery': {
            const recovery = settings['agents.providers'][binding.provider].recovery;
            const applyRecovery = (value: typeof recovery): void =>
                onFieldChange(
                    'agents.providers',
                    withProviderField(settings, binding.provider, { recovery: value }),
                );
            return {
                labelFor: controlId,
                toggle: (
                    <Switch
                        id={controlId}
                        aria-label={t('settings.row.providerRecovery.label', {
                            provider: agentProviderCatalog[binding.provider].displayName,
                        })}
                        checked={recovery.enabled}
                        className="mt-0.5"
                        onCheckedChange={(enabled) => applyRecovery({ ...recovery, enabled })}
                    />
                ),
                control: recovery.enabled ? (
                    <ProviderRecoveryEditor
                        id={controlId}
                        provider={binding.provider}
                        value={recovery}
                        onChange={applyRecovery}
                    />
                ) : undefined,
            };
        }
        case 'provider-usage-guard': {
            const usageGuard = settings['agents.providers'][binding.provider].usageGuard;
            return {
                control: (
                    <ProviderUsageGuardEditor
                        id={controlId}
                        provider={binding.provider}
                        value={usageGuard}
                        onChange={(value) =>
                            onFieldChange(
                                'agents.providers',
                                withProviderField(settings, binding.provider, {
                                    usageGuard: value,
                                }),
                            )
                        }
                    />
                ),
            };
        }
        case 'provider-actions':
            return {
                control: !agentProviderCatalog[binding.provider].capabilities.actions ? (
                    <FieldDescription>
                        {t('settings.row.providerActions.unavailable', {
                            provider: agentProviderCatalog[binding.provider].displayName,
                        })}
                    </FieldDescription>
                ) : (
                    <AgentActionSettingsEditor
                        provider={binding.provider}
                        value={settings['agents.providers'][binding.provider].actions}
                        onChange={(actions) =>
                            onFieldChange(
                                'agents.providers',
                                withProviderField(settings, binding.provider, { actions }),
                            )
                        }
                    />
                ),
            };
        case 'provider-chat-defaults':
            return { control: <ChatDefaultsForm provider={binding.provider} /> };
        case 'provider-skill-health':
            return {
                control: (
                    <ProviderSkillHealth
                        agentSkillHealth={agentSkillHealth}
                        provider={binding.provider}
                    />
                ),
            };
    }
}

export function ProviderSettingRowControl({
    agentHookHealth,
    agentSkillHealth,
    binding,
    context,
    controlId,
    onFieldChange,
    onReset,
    row,
    showAdvancedTag,
}: {
    agentHookHealth?: AgentHookHealthMap;
    agentSkillHealth?: AgentSkillHealth;
    binding: ProviderRowBinding;
    context: SettingsValueContext;
    controlId: string;
    onFieldChange: <K extends keyof AppSettings>(
        key: K,
        value: AppSettings[K],
        member?: string,
    ) => void;
    onReset: () => void;
    row: SettingRowDescriptor;
    showAdvancedTag?: boolean;
}) {
    const { t } = useTranslation();
    const { control, status, isStatusFirst, toggle, labelFor } = providerRowControl(t, {
        agentHookHealth,
        agentSkillHealth,
        binding,
        controlId,
        onFieldChange,
        settings: context.settings,
    });
    return (
        <SettingRowChrome
            control={control}
            fullWidth={isFullWidthRow(row)}
            isStatusFirst={isStatusFirst}
            labelFor={labelFor}
            modified={isRowModified(row.binding, context)}
            resettable={isRowResettable(row.binding)}
            row={row}
            showAdvancedTag={showAdvancedTag}
            status={status}
            toggle={toggle}
            onReset={onReset}
        />
    );
}
