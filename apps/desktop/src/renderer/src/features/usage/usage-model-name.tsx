import { useRef } from 'react';

import type { UsageModelUnitPrice } from '@caxri/protocol';

import { Tooltip } from '../../components/ui/tooltip';
import { useIsOverflowing } from '../../hooks/use-is-overflowing';
import { useTranslation } from '../../i18n';
import {
    displayModelName,
    formatModelUnitPriceCompact,
    formatModelUnitPriceTooltip,
} from './usage-presentation';

/**
 * A Models table model name. Prefers the resolved canonical model name when aliased (keeping the raw alias as a muted
 * sub-line and full Tooltip) and optionally displays compact per-1M unit pricing with a full breakdown Tooltip.
 */
export function UsageModelName({
    model,
    resolvedModel,
    unitPrice,
}: {
    model: string;
    resolvedModel?: string;
    unitPrice?: UsageModelUnitPrice;
}) {
    const { t } = useTranslation();
    const primary = displayModelName(model, resolvedModel);
    const hasAlias = Boolean(resolvedModel && resolvedModel !== model);
    const reference = useRef<HTMLSpanElement>(null);
    const isClipped = useIsOverflowing(reference, primary);
    const nameTooltip = hasAlias ? `${primary} (${model})` : primary;
    const priceCompact = unitPrice ? formatModelUnitPriceCompact(t, unitPrice) : undefined;
    const priceTooltip = unitPrice ? formatModelUnitPriceTooltip(t, unitPrice) : undefined;
    return (
        <div className="flex min-w-0 flex-col leading-tight">
            <Tooltip content={nameTooltip} disabled={!isClipped && !hasAlias}>
                <span ref={reference} className="min-w-0 truncate font-mono text-[11px]">
                    {primary}
                </span>
            </Tooltip>
            {hasAlias && (
                <span className="min-w-0 truncate font-mono text-[10px] text-muted">{model}</span>
            )}
            {priceCompact && priceTooltip && (
                <Tooltip content={priceTooltip}>
                    <span className="min-w-0 cursor-default truncate text-[10px] text-muted tabular-nums">
                        {priceCompact}
                    </span>
                </Tooltip>
            )}
        </div>
    );
}
