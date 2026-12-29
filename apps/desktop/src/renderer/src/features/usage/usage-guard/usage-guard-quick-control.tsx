import { useState } from 'react';

import type { AgentProvider, AgentUsageGuardSettings } from '@caxri/protocol';
import {
    agentProviderCatalog,
    MAX_USAGE_GUARD_PERCENT,
    MIN_USAGE_GUARD_PERCENT,
    parseUsageGuardPercentInput,
} from '@caxri/protocol';

import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { useTranslation } from '../../../i18n';
import { isImeComposing } from '../../../lib/ime';
import { cn } from '../../../lib/utilities';
import {
    resetProviderUsageGuard,
    saveProviderUsageGuardField,
} from './usage-guard-settings-client';
import { isProviderUsageGuardModified } from './usage-guard-values';

interface DraftState {
    canonical: string;
    error?: string;
    value: string;
}

function toCanonical(value: number | null): string {
    return value === null ? '' : String(value);
}

function resolveDraft(state: DraftState, canonical: string): DraftState {
    return state.canonical === canonical ? state : { canonical, value: canonical };
}

function ThresholdChipInput({
    field,
    label,
    onError,
    provider,
    value,
}: {
    field: keyof AgentUsageGuardSettings;
    label: string;
    onError: (error: string | undefined) => void;
    provider: AgentProvider;
    value: number | null;
}) {
    const { t } = useTranslation();
    const canonical = toCanonical(value);
    const [draftState, setDraftState] = useState<DraftState>({ canonical, value: canonical });
    const draft = resolveDraft(draftState, canonical);
    const providerName = agentProviderCatalog[provider].displayName;

    const commit = (): void => {
        const parsed = parseUsageGuardPercentInput(draft.value);
        if (!parsed.ok) {
            const error = t('usage.limits.quick.rangeError', {
                min: MIN_USAGE_GUARD_PERCENT,
                max: MAX_USAGE_GUARD_PERCENT,
            });
            setDraftState({ ...draft, error });
            onError(error);
            return;
        }
        const nextCanonical = toCanonical(parsed.value);
        setDraftState({ canonical: nextCanonical, value: nextCanonical });
        onError(undefined);
        if (parsed.value !== value) saveProviderUsageGuardField(provider, field, parsed.value);
    };

    const hasValue = draft.value.trim() !== '';

    return (
        <label className="inline-flex items-center gap-1 text-[11px] whitespace-nowrap text-muted">
            <span className="shrink-0">{label}</span>
            <span className="relative inline-flex items-center">
                <Input
                    aria-invalid={Boolean(draft.error)}
                    aria-label={`${providerName} ${label}`}
                    className={cn(
                        'h-6 w-14 rounded-sm bg-background text-right text-[11px] text-foreground tabular-nums',
                        hasValue ? 'px-1 pr-3.5' : 'px-1.5',
                    )}
                    inputMode="numeric"
                    max={MAX_USAGE_GUARD_PERCENT}
                    min={MIN_USAGE_GUARD_PERCENT}
                    placeholder={t('usage.limits.quick.none')}
                    type="text"
                    value={draft.value}
                    onBlur={commit}
                    onChange={(event) => {
                        setDraftState({ canonical, value: event.target.value });
                        onError(undefined);
                    }}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && !isImeComposing(event)) {
                            event.currentTarget.blur();
                        } else if (event.key === 'Escape' && !isImeComposing(event)) {
                            event.stopPropagation();
                            setDraftState({ canonical, value: canonical });
                            onError(undefined);
                        }
                    }}
                />
                {hasValue && (
                    <span
                        aria-hidden
                        className="pointer-events-none absolute right-1 text-[10px] text-muted"
                    >
                        %
                    </span>
                )}
            </span>
        </label>
    );
}

/**
 * Compact inline editor for a provider's 5-hour and weekly usage guard thresholds, shared by the status bar hover card,
 * the Usage page, and the single-Session Usage page.
 */
export function UsageGuardQuickControl({
    provider,
    showLabel = false,
    value,
}: {
    provider: AgentProvider;
    /**
     * Renders a muted leading label (`Max limits`) when the host surface does not already supply a row label.
     */
    showLabel?: boolean;
    value: AgentUsageGuardSettings;
}) {
    const { t } = useTranslation();
    const [errors, setErrors] = useState<Partial<Record<keyof AgentUsageGuardSettings, string>>>(
        {},
    );
    const error = errors.fiveHourMaxPercent ?? errors.weeklyMaxPercent;
    const isModified = isProviderUsageGuardModified(provider, value);
    return (
        <div
            aria-label={t('usage.limits.quick.label', {
                provider: agentProviderCatalog[provider].displayName,
            })}
            className="flex flex-col gap-0.5"
            data-usage-guard-quick={provider}
            role="group"
            onClick={(event) => event.stopPropagation()}
        >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {showLabel && (
                    <span className="shrink-0 text-[11px] text-muted">
                        {t('statusBar.usage.maxLimits')}
                    </span>
                )}
                <ThresholdChipInput
                    field="fiveHourMaxPercent"
                    label={t('usage.limits.quick.fiveHour')}
                    provider={provider}
                    value={value.fiveHourMaxPercent}
                    onError={(nextError) =>
                        setErrors((previous) => ({ ...previous, fiveHourMaxPercent: nextError }))
                    }
                />
                <ThresholdChipInput
                    field="weeklyMaxPercent"
                    label={t('usage.limits.quick.weekly')}
                    provider={provider}
                    value={value.weeklyMaxPercent}
                    onError={(nextError) =>
                        setErrors((previous) => ({ ...previous, weeklyMaxPercent: nextError }))
                    }
                />
                {isModified && (
                    <Button
                        className="h-6 shrink-0 rounded-sm px-1.5 text-[11px] whitespace-nowrap text-muted hover:text-foreground"
                        data-usage-guard-reset={provider}
                        size="inline"
                        variant="ghost"
                        onClick={() => {
                            setErrors({});
                            resetProviderUsageGuard(provider);
                        }}
                    >
                        {t('usage.limits.quick.reset')}
                    </Button>
                )}
            </div>
            {error && (
                <span className="text-[11px] leading-tight text-danger" role="alert">
                    {error}
                </span>
            )}
        </div>
    );
}
