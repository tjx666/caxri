import { useState } from 'react';

import type { AgentProvider, AgentUsageGuardSettings } from '@caxri/protocol';
import {
    agentProviderCatalog,
    MAX_USAGE_GUARD_PERCENT,
    MIN_USAGE_GUARD_PERCENT,
    parseUsageGuardPercentInput,
    usageGuardReservePercent,
} from '@caxri/protocol';

import { FieldDescription } from '../../../components/ui/field';
import { Input } from '../../../components/ui/input';
import { useTranslation } from '../../../i18n';
import { isImeComposing } from '../../../lib/ime';
import { cn } from '../../../lib/utilities';

interface FieldDraft {
    canonical: string;
    error?: string;
    value: string;
}

function toCanonical(value: number | null): string {
    return value === null ? '' : String(value);
}

function currentDraft(state: FieldDraft, canonical: string): FieldDraft {
    return state.canonical === canonical ? state : { canonical, value: canonical };
}

function UsageGuardPercentField({
    id,
    label,
    providerName,
    value,
    onChange,
}: {
    id: string;
    label: string;
    providerName: string;
    value: number | null;
    onChange: (value: number | null) => void;
}) {
    const { t } = useTranslation();
    const canonical = toCanonical(value);
    const [draftState, setDraftState] = useState<FieldDraft>({ canonical, value: canonical });
    const draft = currentDraft(draftState, canonical);

    const commit = (): void => {
        const parsed = parseUsageGuardPercentInput(draft.value);
        if (!parsed.ok) {
            setDraftState({
                ...draft,
                error: t('settings.providerUsageGuard.rangeError', {
                    min: MIN_USAGE_GUARD_PERCENT,
                    max: MAX_USAGE_GUARD_PERCENT,
                }),
            });
            return;
        }
        const nextCanonical = toCanonical(parsed.value);
        setDraftState({ canonical: nextCanonical, value: nextCanonical });
        if (parsed.value !== value) onChange(parsed.value);
    };

    const preview = parseUsageGuardPercentInput(draft.value);
    const previewValue = preview.ok ? preview.value : value;
    const hasValue = draft.value.trim() !== '';

    return (
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-[11px] text-muted" htmlFor={id}>
            <span>{label}</span>
            <span className="relative">
                <Input
                    aria-invalid={Boolean(draft.error)}
                    aria-label={t('settings.providerUsageGuard.inputAriaLabel', {
                        provider: providerName,
                        label,
                    })}
                    className={cn('bg-background text-foreground tabular-nums', hasValue && 'pr-7')}
                    id={id}
                    inputMode="numeric"
                    placeholder={t('settings.providerUsageGuard.noLimit')}
                    type="text"
                    value={draft.value}
                    onBlur={commit}
                    onChange={(event) => setDraftState({ canonical, value: event.target.value })}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && !isImeComposing(event)) {
                            event.currentTarget.blur();
                        } else if (event.key === 'Escape' && !isImeComposing(event)) {
                            event.stopPropagation();
                            setDraftState({ canonical, value: canonical });
                        }
                    }}
                />
                {hasValue && (
                    <span
                        aria-hidden
                        className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-[11px] text-muted"
                    >
                        %
                    </span>
                )}
            </span>
            {draft.error ? (
                <span className="text-danger" role="alert">
                    {draft.error}
                </span>
            ) : (
                <span className="text-[11px] text-muted tabular-nums">
                    {previewValue === null
                        ? t('settings.providerUsageGuard.noLimitHint')
                        : t('settings.providerUsageGuard.reserveHint', {
                              reserve: usageGuardReservePercent(previewValue),
                          })}
                </span>
            )}
        </label>
    );
}

/**
 * Per-provider editor in Settings › Agents for the 5-hour and weekly usage guard thresholds (`1..99`, blank = no
 * limit).
 */
export function ProviderUsageGuardEditor({
    id,
    provider,
    value,
    onChange,
}: {
    id: string;
    provider: AgentProvider;
    value: AgentUsageGuardSettings;
    onChange: (value: AgentUsageGuardSettings) => void;
}) {
    const { t } = useTranslation();
    const providerName = agentProviderCatalog[provider].displayName;
    return (
        <div
            className="flex flex-col gap-2.5 rounded-md border border-border bg-elevated p-3"
            data-provider-usage-guard={provider}
        >
            <div className="flex gap-3">
                <UsageGuardPercentField
                    id={`${id}-five-hour`}
                    label={t('settings.providerUsageGuard.fiveHourLabel')}
                    providerName={providerName}
                    value={value.fiveHourMaxPercent}
                    onChange={(fiveHourMaxPercent) => onChange({ ...value, fiveHourMaxPercent })}
                />
                <UsageGuardPercentField
                    id={`${id}-weekly`}
                    label={t('settings.providerUsageGuard.weeklyLabel')}
                    providerName={providerName}
                    value={value.weeklyMaxPercent}
                    onChange={(weeklyMaxPercent) => onChange({ ...value, weeklyMaxPercent })}
                />
            </div>
            {provider === 'antigravity' && (
                <FieldDescription>{t('settings.providerUsageGuard.groupedNote')}</FieldDescription>
            )}
        </div>
    );
}
