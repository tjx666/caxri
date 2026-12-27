/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { useState } from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { StyleSheet, Text, View } from 'react-native';
import Svg, {
    Circle,
    Defs,
    Line,
    LinearGradient,
    Path,
    Stop,
    Text as SvgText,
} from 'react-native-svg';

import { useTranslation } from '../../i18n';
import { mobileRadius, mobileSpace, mobileType } from '../../theme/scale';
import type { MobileTheme } from '../../theme/tokens';
import {
    buildDualSeriesGeometry,
    buildLineSeriesGeometry,
    formatLatency,
    formatRate,
} from './chart-geometry';
import type { StabilitySegmentKind } from './diagnosis';

const LATENCY_HEIGHT = 152;
const THROUGHPUT_HEIGHT = 136;

const useChartWidth = (fallback = 300) => {
    const [width, setWidth] = useState(fallback);
    const onLayout = (event: LayoutChangeEvent): void => {
        const next = Math.floor(event.nativeEvent.layout.width);
        if (next !== width && next > 0) setWidth(next);
    };
    return { onLayout, width };
};

const findLastValidPoint = (points: ReturnType<typeof buildLineSeriesGeometry>['points']) => {
    for (let index = points.length - 1; index >= 0; index -= 1) {
        const candidate = points[index];
        if (!candidate.isTimeout) return candidate;
    }
    return;
};

const LatencySvg = ({
    geometry,
    phoneRelayY,
    theme,
    width,
}: {
    geometry: ReturnType<typeof buildLineSeriesGeometry>;
    phoneRelayY: number | null;
    theme: MobileTheme;
    width: number;
}) => {
    const lastValidPoint = findLastValidPoint(geometry.points);
    const timeoutPoints = geometry.points.filter((point) => point.isTimeout);
    return (
        <Svg height={LATENCY_HEIGHT} width={width}>
            <Defs>
                <LinearGradient id="latencyFill" x1="0" x2="0" y1="0" y2="1">
                    <Stop offset="0" stopColor={theme.primary} stopOpacity="0.28" />
                    <Stop offset="1" stopColor={theme.primary} stopOpacity="0.02" />
                </LinearGradient>
            </Defs>
            <Line
                stroke={theme.border}
                strokeDasharray="3,3"
                strokeWidth={1}
                x1={0}
                x2={width}
                y1={geometry.plotTop}
                y2={geometry.plotTop}
            />
            <Line
                stroke={theme.border}
                strokeDasharray="3,3"
                strokeWidth={1}
                x1={0}
                x2={width}
                y1={(geometry.plotTop + geometry.plotBottom) / 2}
                y2={(geometry.plotTop + geometry.plotBottom) / 2}
            />
            <Line
                stroke={theme.border}
                strokeWidth={1}
                x1={0}
                x2={width}
                y1={geometry.plotBottom}
                y2={geometry.plotBottom}
            />
            {phoneRelayY !== null ? (
                <Line
                    stroke={theme.warning}
                    strokeDasharray="5,4"
                    strokeWidth={1.5}
                    x1={0}
                    x2={width}
                    y1={phoneRelayY}
                    y2={phoneRelayY}
                />
            ) : null}
            {geometry.areaPath ? <Path d={geometry.areaPath} fill="url(#latencyFill)" /> : null}
            {geometry.linePath ? (
                <Path
                    d={geometry.linePath}
                    fill="none"
                    stroke={theme.primary}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                />
            ) : null}
            {timeoutPoints.map((point) => (
                <Circle
                    cx={point.x}
                    cy={geometry.plotBottom - 3}
                    fill={theme.danger}
                    key={`timeout-${point.x}`}
                    r={3.5}
                />
            ))}
            {lastValidPoint ? (
                <>
                    <Circle
                        cx={lastValidPoint.x}
                        cy={lastValidPoint.y}
                        fill={theme.primary}
                        opacity={0.25}
                        r={6}
                    />
                    <Circle
                        cx={lastValidPoint.x}
                        cy={lastValidPoint.y}
                        fill={theme.primary}
                        r={3}
                        stroke={theme.text}
                        strokeWidth={1.25}
                    />
                </>
            ) : null}
            {/* oxlint-disable-next-line typescript/no-deprecated -- react-native-svg TextProps inherits TransformProps.@deprecated without own JSDoc */}
            <SvgText fill={theme.muted} fontSize={11} x={6} y={geometry.plotTop + 10}>
                {formatLatency(geometry.maxY)}
            </SvgText>
            <SvgText
                fill={theme.muted}
                fontSize={11}
                // oxlint-disable-next-line typescript/no-deprecated -- react-native-svg TextProps inherits TransformProps.@deprecated without own JSDoc
                x={6}
                // oxlint-disable-next-line typescript/no-deprecated -- react-native-svg TextProps inherits TransformProps.@deprecated without own JSDoc
                y={(geometry.plotTop + geometry.plotBottom) / 2 - 3}
            >
                {formatLatency(geometry.midY)}
            </SvgText>
        </Svg>
    );
};

export const LatencyChart = ({
    phoneRelayRttMs,
    samples,
    theme,
}: {
    phoneRelayRttMs: number | null;
    samples: ReadonlyArray<number | null>;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const { onLayout, width } = useChartWidth();
    const hasSamples = samples.length > 0;
    const hasTimeouts = samples.some((value) => value === null);
    const maxBaseline = Math.max(
        100,
        phoneRelayRttMs !== null ? Math.ceil(phoneRelayRttMs * 1.2) : 0,
    );
    const geometry = buildLineSeriesGeometry(samples, width, LATENCY_HEIGHT, {
        minMax: maxBaseline,
        paddingBottom: 20,
        paddingTop: 12,
        paddingX: 6,
    });
    const phoneRelayY =
        phoneRelayRttMs === null
            ? null
            : Math.round(
                  (geometry.plotBottom -
                      (Math.min(phoneRelayRttMs, geometry.maxY) / geometry.maxY) *
                          (geometry.plotBottom - geometry.plotTop)) *
                      10,
              ) / 10;

    const validSamples = samples.filter((value): value is number => value !== null);
    const timeoutCount = samples.length - validSamples.length;
    const latestSample = validSamples.at(-1);
    const chartA11y =
        latestSample === undefined
            ? t('connectionStatus.chart.emptyLatency')
            : t('connectionStatus.chart.a11y.latency', {
                  count: samples.length,
                  latest: formatLatency(latestSample),
                  timeouts: timeoutCount,
              });

    return (
        <View style={styles.chartWrap}>
            <View
                accessibilityLabel={chartA11y}
                accessible
                onLayout={onLayout}
                style={[
                    styles.chartFrame,
                    { backgroundColor: theme.elevated, borderColor: theme.border },
                ]}
                testID="connection-latency-chart"
            >
                {hasSamples ? (
                    <LatencySvg
                        geometry={geometry}
                        phoneRelayY={phoneRelayY}
                        theme={theme}
                        width={width}
                    />
                ) : (
                    <Text style={[styles.chartEmpty, { color: theme.muted }]}>
                        {t('connectionStatus.chart.emptyLatency')}
                    </Text>
                )}
            </View>
            <View style={styles.legendRow}>
                <LegendItem
                    color={theme.primary}
                    label={t('connectionStatus.latency.legendE2e')}
                    theme={theme}
                />
                {phoneRelayRttMs !== null ? (
                    <LegendItem
                        color={theme.warning}
                        dashed
                        label={`${t('connectionStatus.latency.legendPhoneRelay')} (${formatLatency(phoneRelayRttMs)})`}
                        theme={theme}
                    />
                ) : null}
                {hasTimeouts ? (
                    <LegendItem
                        color={theme.danger}
                        label={t('connectionStatus.latency.legendTimeout')}
                        theme={theme}
                    />
                ) : null}
            </View>
        </View>
    );
};

export const ThroughputChart = ({
    downSeries,
    theme,
    upSeries,
}: {
    downSeries: readonly number[];
    theme: MobileTheme;
    upSeries: readonly number[];
}) => {
    const { t } = useTranslation();
    const { onLayout, width } = useChartWidth();
    const hasTraffic = downSeries.some((value) => value > 0) || upSeries.some((value) => value > 0);
    const geometry = buildDualSeriesGeometry(downSeries, upSeries, width, THROUGHPUT_HEIGHT, {
        minMax: 2_048,
        paddingBottom: 18,
        paddingTop: 12,
        paddingX: 4,
    });

    const chartA11y = hasTraffic
        ? t('connectionStatus.chart.a11y.throughput', {
              down: formatRate(downSeries.at(-1) ?? 0),
              up: formatRate(upSeries.at(-1) ?? 0),
          })
        : t('connectionStatus.chart.emptyThroughput');

    return (
        <View style={styles.chartWrap}>
            <View
                accessibilityLabel={chartA11y}
                accessible
                onLayout={onLayout}
                style={[
                    styles.chartFrame,
                    { backgroundColor: theme.elevated, borderColor: theme.border },
                ]}
                testID="connection-throughput-chart"
            >
                {!hasTraffic ? (
                    <Text style={[styles.chartEmpty, { color: theme.muted }]}>
                        {t('connectionStatus.chart.emptyThroughput')}
                    </Text>
                ) : (
                    <Svg height={THROUGHPUT_HEIGHT} width={width}>
                        <Defs>
                            <LinearGradient id="downFill" x1="0" x2="0" y1="0" y2="1">
                                <Stop offset="0" stopColor={theme.success} stopOpacity="0.28" />
                                <Stop offset="1" stopColor={theme.success} stopOpacity="0.02" />
                            </LinearGradient>
                            <LinearGradient id="upFill" x1="0" x2="0" y1="0" y2="1">
                                <Stop offset="0" stopColor={theme.primary} stopOpacity="0.24" />
                                <Stop offset="1" stopColor={theme.primary} stopOpacity="0.02" />
                            </LinearGradient>
                        </Defs>
                        <Line
                            stroke={theme.border}
                            strokeDasharray="3,3"
                            strokeWidth={1}
                            x1={0}
                            x2={width}
                            y1={geometry.plotTop}
                            y2={geometry.plotTop}
                        />
                        <Line
                            stroke={theme.border}
                            strokeDasharray="3,3"
                            strokeWidth={1}
                            x1={0}
                            x2={width}
                            y1={(geometry.plotTop + geometry.plotBottom) / 2}
                            y2={(geometry.plotTop + geometry.plotBottom) / 2}
                        />
                        <Line
                            stroke={theme.border}
                            strokeWidth={1}
                            x1={0}
                            x2={width}
                            y1={geometry.plotBottom}
                            y2={geometry.plotBottom}
                        />
                        {geometry.primaryAreaPath ? (
                            <Path d={geometry.primaryAreaPath} fill="url(#downFill)" />
                        ) : null}
                        {geometry.secondaryAreaPath ? (
                            <Path d={geometry.secondaryAreaPath} fill="url(#upFill)" />
                        ) : null}
                        {geometry.primaryLinePath ? (
                            <Path
                                d={geometry.primaryLinePath}
                                fill="none"
                                stroke={theme.success}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                            />
                        ) : null}
                        {geometry.secondaryLinePath ? (
                            <Path
                                d={geometry.secondaryLinePath}
                                fill="none"
                                stroke={theme.primary}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                            />
                        ) : null}
                        {/* oxlint-disable-next-line typescript/no-deprecated -- react-native-svg TextProps inherits TransformProps.@deprecated without own JSDoc */}
                        <SvgText fill={theme.muted} fontSize={11} x={6} y={geometry.plotTop + 10}>
                            {formatRate(geometry.maxY)}
                        </SvgText>
                        <SvgText
                            fill={theme.muted}
                            fontSize={11}
                            // oxlint-disable-next-line typescript/no-deprecated -- react-native-svg TextProps inherits TransformProps.@deprecated without own JSDoc
                            x={6}
                            // oxlint-disable-next-line typescript/no-deprecated -- react-native-svg TextProps inherits TransformProps.@deprecated without own JSDoc
                            y={(geometry.plotTop + geometry.plotBottom) / 2 - 3}
                        >
                            {formatRate(geometry.midY)}
                        </SvgText>
                    </Svg>
                )}
            </View>
            <View style={styles.legendRow}>
                <LegendItem
                    color={theme.success}
                    label={t('connectionStatus.speed.legendDown')}
                    theme={theme}
                />
                <LegendItem
                    color={theme.primary}
                    label={t('connectionStatus.speed.legendUp')}
                    theme={theme}
                />
            </View>
        </View>
    );
};

export const StabilityStrip = ({
    segments,
    theme,
}: {
    segments: readonly StabilitySegmentKind[];
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const colorOf = (kind: StabilitySegmentKind): string => {
        if (kind === 'connected') return theme.success;
        if (kind === 'degraded') return theme.warning;
        if (kind === 'offline') return theme.danger;
        return theme.elevated;
    };
    const bars = segments.map((kind, slot) => ({
        id: `window-${segments.length - slot}`,
        kind,
    }));
    const connectedCount = segments.filter((kind) => kind === 'connected').length;
    const degradedCount = segments.filter((kind) => kind === 'degraded').length;
    const offlineCount = segments.filter((kind) => kind === 'offline').length;
    const stripA11y = t('connectionStatus.chart.a11y.stability', {
        connected: connectedCount,
        degraded: degradedCount,
        offline: offlineCount,
        total: segments.length,
    });
    return (
        <View
            accessibilityLabel={stripA11y}
            accessible
            style={styles.stripWrap}
            testID="connection-stability-strip"
        >
            <View style={styles.stripRow}>
                {bars.map((bar) => (
                    <View
                        key={bar.id}
                        style={[styles.stripBar, { backgroundColor: colorOf(bar.kind) }]}
                    />
                ))}
            </View>
            <View style={styles.stripLabels}>
                <Text style={[styles.axisLabel, { color: theme.muted }]}>
                    {t('connectionStatus.events.windowStart')}
                </Text>
                <Text style={[styles.axisLabel, { color: theme.muted }]}>
                    {t('connectionStatus.events.windowEnd')}
                </Text>
            </View>
        </View>
    );
};

export const TwoLegBar = ({
    macRelayRttMs,
    phoneRelayRttMs,
    theme,
}: {
    macRelayRttMs: number | null;
    phoneRelayRttMs: number | null;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const phone = Math.max(0, phoneRelayRttMs ?? 0);
    const mac = Math.max(0, macRelayRttMs ?? 0);
    const total = phone + mac;
    const hasSamples = phoneRelayRttMs !== null || macRelayRttMs !== null;
    const phoneShare = total > 0 ? Math.max(12, Math.round((phone / total) * 100)) : 50;
    const macShare = total > 0 ? Math.max(12, 100 - phoneShare) : 50;
    const isPhoneSlow = phoneRelayRttMs !== null && phoneRelayRttMs >= 200;
    const isMacSlow = macRelayRttMs !== null && macRelayRttMs >= 200;
    const phoneColor = isPhoneSlow ? theme.warning : theme.primary;
    const macColor = isMacSlow ? theme.warning : theme.success;
    const slowSuffix = ` · ${t('connectionStatus.relay.slow')}`;
    const phoneLabel =
        phoneRelayRttMs !== null
            ? `${t('connectionStatus.relay.legPhone')} · ${formatLatency(phoneRelayRttMs)}${isPhoneSlow ? slowSuffix : ''}`
            : t('connectionStatus.relay.legPhone');
    const macLabel =
        macRelayRttMs !== null
            ? `${t('connectionStatus.relay.legMac')} · ${formatLatency(macRelayRttMs)}${isMacSlow ? slowSuffix : ''}`
            : t('connectionStatus.relay.legMac');
    const a11yLabel = hasSamples
        ? `${phoneRelayRttMs !== null ? phoneLabel : t('connectionStatus.relay.topologyLegUnavailable', { leg: t('connectionStatus.relay.legPhone') })}; ${macRelayRttMs !== null ? macLabel : t('connectionStatus.relay.topologyLegUnavailable', { leg: t('connectionStatus.relay.legMac') })}`
        : t('connectionStatus.chart.a11y.twoLegEmpty');

    return (
        <View accessibilityLabel={a11yLabel} accessible style={styles.twoLegWrap}>
            <View style={[styles.twoLegTrack, { backgroundColor: theme.elevated }]}>
                {hasSamples ? (
                    <>
                        <View
                            style={[
                                styles.twoLegFill,
                                { backgroundColor: phoneColor, flex: phoneShare },
                            ]}
                        />
                        <View
                            style={[
                                styles.twoLegFill,
                                { backgroundColor: macColor, flex: macShare },
                            ]}
                        />
                    </>
                ) : (
                    <View style={[styles.twoLegFill, { backgroundColor: theme.border, flex: 1 }]} />
                )}
            </View>
            <View style={styles.stripLabels}>
                <LegendItem
                    color={hasSamples ? phoneColor : theme.muted}
                    label={phoneLabel}
                    theme={theme}
                />
                <LegendItem
                    color={hasSamples ? macColor : theme.muted}
                    label={macLabel}
                    theme={theme}
                />
            </View>
        </View>
    );
};

const LegendItem = ({
    color,
    dashed = false,
    label,
    theme,
}: {
    color: string;
    dashed?: boolean;
    label: string;
    theme: MobileTheme;
}) => (
    <View style={styles.legendItem}>
        <View style={[dashed ? styles.legendDash : styles.legendDot, { backgroundColor: color }]} />
        <Text numberOfLines={1} style={[styles.legendText, { color: theme.muted }]}>
            {label}
        </Text>
    </View>
);

const styles = StyleSheet.create({
    axisLabel: { ...mobileType.caption, fontVariant: ['tabular-nums'] },
    chartEmpty: { ...mobileType.meta, textAlign: 'center' },
    chartFrame: {
        alignItems: 'center',
        borderRadius: mobileRadius.sm,
        borderWidth: 1,
        justifyContent: 'center',
        minHeight: 136,
        overflow: 'hidden',
        width: '100%',
    },
    chartWrap: { gap: mobileSpace.xs },
    legendDash: { borderRadius: 1, height: 2, width: 10 },
    legendDot: { borderRadius: 4, height: 8, width: 8 },
    legendItem: { alignItems: 'center', flexDirection: 'row', flexShrink: 1, gap: 6 },
    legendRow: {
        alignItems: 'center',
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: mobileSpace.md,
    },
    legendText: { ...mobileType.caption, fontVariant: ['tabular-nums'] },
    stripBar: { borderRadius: 2, flex: 1, height: 14 },
    stripLabels: {
        alignItems: 'center',
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        gap: mobileSpace.sm,
    },
    stripRow: { flexDirection: 'row', gap: 3, width: '100%' },
    stripWrap: { gap: mobileSpace.xs },
    twoLegFill: { height: 8 },
    twoLegTrack: {
        borderRadius: 4,
        flexDirection: 'row',
        gap: 2,
        height: 8,
        overflow: 'hidden',
        width: '100%',
    },
    twoLegWrap: { gap: mobileSpace.xs },
});

/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
