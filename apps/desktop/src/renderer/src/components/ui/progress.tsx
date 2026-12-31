import { Progress as ProgressPrimitive } from '@base-ui/react/progress';

import { cn } from '@/lib/utilities';

const indicatorVariants = {
    /**
     * Work advancing toward done (the update download): an `--accent` fill that eases between readings.
     */
    progress:
        'bg-accent transition-[width] duration-(--motion-expand) ease-(--motion-ease-emphasized) motion-reduce:transition-none',
    /**
     * A measured quantity (a plan-limit window): a `--chart` fill that jumps straight to each new reading, because a
     * data refresh sliding the bar reads as usage growing in real time.
     */
    meter: 'bg-chart',
    /**
     * A meter near its cap.
     */
    meterWarning: 'bg-warning',
} as const;

export type ProgressVariant = keyof typeof indicatorVariants;

const trackSizes = {
    default: 'h-1.5',
    compact: 'h-1',
} as const;

export type ProgressSize = keyof typeof trackSizes;

/**
 * Progress bar. Base UI's `Progress.Root` owns the `role="progressbar"` semantics and forwards
 * `aria-value*`/`aria-label`, so callers only ever pass `value`. `value={null}` reports indeterminate to assistive tech
 * while the indicator keeps a bounded 20% fill, the visual convention the update download bar established for an
 * unknown total.
 */
export function Progress({
    className,
    marker,
    pace,
    size = 'default',
    value,
    variant = 'progress',
    ...properties
}: ProgressPrimitive.Root.Props & {
    variant?: ProgressVariant;
    size?: ProgressSize;
    /**
     * Optional vertical threshold marker rendered at `percent` (0..100 from the left).
     */
    marker?: { percent: number };
    /**
     * Optional even-pace marker for a remaining-percent rate-limit bar. Draws a vertical tick at `evenPercent` and,
     * when the remaining value falls short of it, shades the shortfall interval with diagonal `--warning` stripes.
     */
    pace?: { evenPercent: number };
}) {
    const clampedValue = typeof value === 'number' ? Math.min(100, Math.max(0, value)) : undefined;
    const clampedEvenPace =
        pace === undefined ? undefined : Math.min(100, Math.max(0, pace.evenPercent));
    const hasPaceShortfall =
        clampedValue !== undefined &&
        clampedEvenPace !== undefined &&
        clampedValue < clampedEvenPace;
    return (
        <ProgressPrimitive.Root
            data-slot="progress"
            value={value}
            className={cn('relative block w-full', className)}
            {...properties}
        >
            <ProgressPrimitive.Track
                data-slot="progress-track"
                className={cn(
                    'relative w-full overflow-hidden rounded bg-[color-mix(in_srgb,var(--border)_50%,var(--elevated))]',
                    trackSizes[size],
                )}
            >
                <ProgressPrimitive.Indicator
                    data-slot="progress-indicator"
                    className={cn(
                        'block h-full rounded data-indeterminate:w-1/5',
                        indicatorVariants[variant],
                    )}
                />
                {hasPaceShortfall && (
                    <span
                        aria-hidden
                        className="pointer-events-none absolute inset-y-0"
                        data-progress-pace-shortfall=""
                        style={{
                            left: `${clampedValue}%`,
                            width: `${clampedEvenPace - clampedValue}%`,
                            backgroundColor: 'color-mix(in srgb, var(--warning) 18%, transparent)',
                            backgroundImage:
                                'repeating-linear-gradient(-45deg, color-mix(in srgb, var(--warning) 80%, transparent) 0 3px, transparent 3px 6px)',
                        }}
                    />
                )}
            </ProgressPrimitive.Track>
            {marker && (
                <span
                    aria-hidden
                    className="pointer-events-none absolute -top-0.5 -bottom-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground/60"
                    data-progress-marker=""
                    style={{ left: `${marker.percent}%` }}
                />
            )}
            {clampedEvenPace !== undefined && (
                <span
                    aria-hidden
                    className="pointer-events-none absolute -top-0.5 -bottom-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground/90"
                    data-progress-pace-marker=""
                    style={{ left: `${clampedEvenPace}%` }}
                />
            )}
        </ProgressPrimitive.Root>
    );
}
