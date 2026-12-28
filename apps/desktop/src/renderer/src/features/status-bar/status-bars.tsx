const DEFAULT_BAR_WIDTH = 4;
const BAR_GAP = 2;
const CHART_HEIGHT = 24;

/**
 * One bar of a {@link StatusBars} chart.
 */
export interface StatusBar {
    /**
     * Stable React key, such as the sample's timestamp or local day.
     */
    key: string;
    /**
     * Screen-reader text for this bar, such as `2026-11-04: $1.20`. The chart itself is decorative, so when any bar
     * carries a label they are all exposed as a visually hidden list.
     */
    label?: string;
    /**
     * Optional semantic highlight (for example today's bar exceeding the weekly daily-average reference line).
     */
    tone?: 'warning';
    value: number;
}

export interface StatusBarReferenceLine {
    /**
     * Screen-reader description for the horizontal line, appended to the visually hidden list.
     */
    label?: string;
    /**
     * Value on the chart's zero-based scale where the horizontal dashed reference line sits.
     */
    value: number;
}

/**
 * A hover card's small bar chart: values oldest to newest on a zero-based scale whose top is captioned, so the bars
 * read as values rather than as a shape. The newest bar is drawn in the foreground ink; the rest stay muted, and a zero
 * value keeps a one-pixel stub so its slot still reads as a day or sample. Renders nothing when every value is zero
 * unless a positive `referenceLine` is provided.
 */
export function StatusBars({
    barWidth = DEFAULT_BAR_WIDTH,
    bars,
    caption,
    captionPlacement = 'inline',
    referenceLine,
}: {
    /**
     * Pixel width of each bar; a short series such as a week of days reads better with wider bars.
     */
    barWidth?: number;
    bars: readonly StatusBar[];
    /**
     * Labels the top of the scale, such as `Max 112 tok/s`.
     */
    caption: (max: number) => string;
    /**
     * Places the caption beside the bars (`inline`, default for short rate labels) or on its own row underneath
     * (`below`, so multi-clause quota captions do not wrap with a leading separator inside a narrow tooltip column).
     */
    captionPlacement?: 'below' | 'inline';
    /**
     * Optional horizontal dashed threshold drawn across the bars (for example the 1/7 daily allowance of a weekly
     * quota).
     */
    referenceLine?: StatusBarReferenceLine;
}) {
    const max = Math.max(0, ...bars.map((bar) => bar.value));
    const reference = referenceLine && referenceLine.value > 0 ? referenceLine.value : undefined;
    const scaleMax = reference === undefined ? max : Math.max(max, reference);
    if (!(scaleMax > 0)) return null;
    const plotHeight = reference === undefined ? CHART_HEIGHT : CHART_HEIGHT - 1;
    const width = bars.length * (barWidth + BAR_GAP) - BAR_GAP;
    const lineY =
        reference === undefined
            ? undefined
            : Math.min(
                  CHART_HEIGHT - 0.5,
                  Math.max(
                      0.5,
                      Math.round(CHART_HEIGHT - (reference / scaleMax) * plotHeight) + 0.5,
                  ),
              );
    const hasAccessibleList = bars.some((bar) => bar.label) || Boolean(referenceLine?.label);
    return (
        <span
            className={
                captionPlacement === 'below'
                    ? 'flex flex-col items-start gap-1'
                    : 'flex items-end gap-1.5'
            }
        >
            <svg
                aria-hidden="true"
                className="flex-none"
                height={CHART_HEIGHT}
                viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
                width={width}
            >
                {bars.map((bar, index) => {
                    const height =
                        bar.value > 0 ? Math.max(1, (bar.value / scaleMax) * plotHeight) : 1;
                    return (
                        <rect
                            key={bar.key}
                            className={
                                bar.tone === 'warning'
                                    ? 'fill-warning'
                                    : index === bars.length - 1
                                      ? 'fill-foreground'
                                      : 'fill-muted'
                            }
                            height={height}
                            rx={1}
                            width={barWidth}
                            x={index * (barWidth + BAR_GAP)}
                            y={CHART_HEIGHT - height}
                        />
                    );
                })}
                {lineY !== undefined && (
                    <>
                        <line
                            className="stroke-elevated"
                            strokeWidth={2}
                            x1={0}
                            x2={width}
                            y1={lineY}
                            y2={lineY}
                        />
                        <line
                            className="stroke-muted"
                            data-reference-line=""
                            strokeDasharray="3 2"
                            strokeWidth={1}
                            x1={0}
                            x2={width}
                            y1={lineY}
                            y2={lineY}
                        />
                    </>
                )}
            </svg>
            <span className="text-muted tabular-nums">{caption(max)}</span>
            {hasAccessibleList && (
                <ul className="sr-only">
                    {bars.map((bar) => (
                        <li key={bar.key}>{bar.label}</li>
                    ))}
                    {referenceLine?.label && <li>{referenceLine.label}</li>}
                </ul>
            )}
        </span>
    );
}
