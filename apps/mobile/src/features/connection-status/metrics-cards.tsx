/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Gauge, Info, Square } from 'lucide-react-native';

import { Button } from '../../components/button';
import { Card, CARD_BORDER_WIDTH } from '../../components/card';
import { Meter } from '../../components/meter';
import { useTranslation } from '../../i18n';
import {
    chipHitSlop,
    mobileRadius,
    mobileSpace,
    mobileType,
    PRESSED_OPACITY,
} from '../../theme/scale';
import type { MobileTheme } from '../../theme/tokens';
import type { RttStats } from './chart-geometry';
import { formatBytes, formatLatency, formatMbps, formatRate } from './chart-geometry';
import type { SpeedTestProgress } from './speed-test';
import { LatencyChart, ThroughputChart } from './svg-charts';

export const LatencyCard = ({
    isConnected,
    isProbing,
    onProbe,
    phoneRelayRttMs,
    rttSamples,
    rttStats,
    theme,
}: {
    isConnected: boolean;
    isProbing: boolean;
    onProbe: () => void;
    phoneRelayRttMs: number | null;
    rttSamples: ReadonlyArray<number | null>;
    rttStats: RttStats;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const lossPercent = `${Math.round(rttStats.lossRatio * 100)}%`;
    return (
        <Card testID="connection-latency-card" theme={theme}>
            <View style={styles.cardHeader}>
                <Text style={[styles.cardTitle, { color: theme.text }]}>
                    {t('connectionStatus.latency.title')}
                </Text>
                <Pressable
                    accessibilityRole="button"
                    disabled={!isConnected || isProbing}
                    hitSlop={chipHitSlop}
                    onPress={onProbe}
                    style={({ pressed }) => [
                        styles.chipButton,
                        {
                            backgroundColor: theme.elevated,
                            borderColor: theme.border,
                            opacity:
                                !isConnected || isProbing ? 0.45 : pressed ? PRESSED_OPACITY : 1,
                        },
                    ]}
                    testID="connection-probe-button"
                >
                    <Text style={[styles.chipButtonText, { color: theme.primary }]}>
                        {t(
                            isProbing
                                ? 'connectionStatus.latency.probing'
                                : 'connectionStatus.latency.probe',
                        )}
                    </Text>
                </Pressable>
            </View>

            <View style={styles.statRow}>
                <StatChip
                    label={t('connectionStatus.latency.now')}
                    theme={theme}
                    value={formatLatency(rttStats.currentMs)}
                />
                <StatChip
                    label={t('connectionStatus.latency.min')}
                    theme={theme}
                    value={formatLatency(rttStats.minMs)}
                />
                <StatChip
                    label={t('connectionStatus.latency.median')}
                    theme={theme}
                    value={formatLatency(rttStats.medianMs)}
                />
                <StatChip
                    label={t('connectionStatus.latency.p95')}
                    theme={theme}
                    value={formatLatency(rttStats.p95Ms)}
                />
                <StatChip
                    label={t('connectionStatus.latency.loss')}
                    theme={theme}
                    value={lossPercent}
                    valueColor={rttStats.lossRatio > 0 ? theme.danger : undefined}
                />
            </View>

            <LatencyChart phoneRelayRttMs={phoneRelayRttMs} samples={rttSamples} theme={theme} />
        </Card>
    );
};

type RunningSpeedTestPhase = 'download' | 'ping' | 'upload';

const runningPhaseOf = (phase: SpeedTestProgress['phase']): RunningSpeedTestPhase | null => {
    switch (phase) {
        case 'ping':
        case 'download':
        case 'upload':
            return phase;
        default:
            return null;
    }
};

export const SpeedCard = ({
    currentDownBps,
    currentUpBps,
    downSeries,
    isConnected,
    onStartSpeedTest,
    onStopSpeedTest,
    relayConfigured,
    sessionBytesDown,
    sessionBytesUp,
    speedTest,
    theme,
    upSeries,
}: {
    currentDownBps: number;
    currentUpBps: number;
    downSeries: readonly number[];
    isConnected: boolean;
    onStartSpeedTest: () => void;
    onStopSpeedTest: () => void;
    relayConfigured: boolean;
    sessionBytesDown: number;
    sessionBytesUp: number;
    speedTest: SpeedTestProgress;
    theme: MobileTheme;
    upSeries: readonly number[];
}) => {
    const { t } = useTranslation();
    const activePhase = runningPhaseOf(speedTest.phase);
    const result = speedTest.result;
    return (
        <Card testID="connection-speed-card" theme={theme}>
            <View style={styles.cardHeader}>
                <Text style={[styles.cardTitle, { color: theme.text }]}>
                    {t('connectionStatus.speed.title')}
                </Text>
                <Text style={[styles.totalText, { color: theme.muted }]}>
                    {t('connectionStatus.speed.sessionTotal', {
                        down: formatBytes(sessionBytesDown),
                        up: formatBytes(sessionBytesUp),
                    })}
                </Text>
            </View>

            <View style={styles.liveRates}>
                <View style={styles.liveRateBox}>
                    <Text style={[styles.statLabel, { color: theme.muted }]}>
                        {t('connectionStatus.speed.liveDown')}
                    </Text>
                    <Text style={[styles.liveRateValue, { color: theme.success }]}>
                        {formatRate(currentDownBps)}
                    </Text>
                </View>
                <View style={styles.liveRateBox}>
                    <Text style={[styles.statLabel, { color: theme.muted }]}>
                        {t('connectionStatus.speed.liveUp')}
                    </Text>
                    <Text style={[styles.liveRateValue, { color: theme.primary }]}>
                        {formatRate(currentUpBps)}
                    </Text>
                </View>
            </View>

            <ThroughputChart downSeries={downSeries} theme={theme} upSeries={upSeries} />

            <View style={[styles.divider, { backgroundColor: theme.border }]} />

            <View style={styles.activeTestSection}>
                <Text style={[styles.subTitle, { color: theme.text }]}>
                    {t('connectionStatus.speed.activeTitle')}
                </Text>
                <Text style={[styles.hintText, { color: theme.muted }]}>
                    {t(
                        isConnected
                            ? 'connectionStatus.speed.activeHint'
                            : 'connectionStatus.speed.offlineHint',
                    )}
                </Text>

                {activePhase ? (
                    <View style={styles.progressWrap} testID="connection-speed-test-progress">
                        <View style={styles.progressHeader}>
                            <Text style={[styles.progressLabel, { color: theme.text }]}>
                                {t(`connectionStatus.speed.phase.${activePhase}`)}
                            </Text>
                            <Text style={[styles.progressLabel, { color: theme.muted }]}>
                                {`${Math.round(speedTest.progress * 100)}%`}
                            </Text>
                        </View>
                        <Meter
                            color={speedTest.phase === 'upload' ? theme.primary : theme.success}
                            ratio={speedTest.progress}
                            theme={theme}
                        />
                        <Text style={[styles.hintText, { color: theme.muted }]}>
                            {`${t('connectionStatus.speed.result.download')} ${formatRate(speedTest.liveDownloadBps)} · ${t('connectionStatus.speed.result.upload')} ${formatRate(speedTest.liveUploadBps)}`}
                        </Text>
                        <Button
                            icon={Square}
                            label={t('connectionStatus.speed.stop')}
                            onPress={onStopSpeedTest}
                            testID="connection-speed-test-stop"
                            theme={theme}
                            variant="outline"
                        />
                    </View>
                ) : (
                    <Button
                        icon={Gauge}
                        isDisabled={!isConnected}
                        label={t(
                            result ? 'connectionStatus.speed.rerun' : 'connectionStatus.speed.run',
                        )}
                        onPress={onStartSpeedTest}
                        testID="connection-speed-test-button"
                        theme={theme}
                        variant={result ? 'outline' : 'primary'}
                    />
                )}

                {speedTest.phase === 'cancelled' ? (
                    <Text style={[styles.hintText, { color: theme.muted }]}>
                        {t('connectionStatus.speed.phase.cancelled')}
                    </Text>
                ) : null}
                {speedTest.phase === 'error' ? (
                    <Text style={[styles.hintText, { color: theme.danger }]}>
                        {t('connectionStatus.speed.phase.error', {
                            error: speedTest.error ?? 'Unknown error',
                        })}
                    </Text>
                ) : null}

                {result ? (
                    <View style={styles.resultGrid} testID="connection-speed-test-results">
                        <ResultTile
                            accent={theme.success}
                            label={t('connectionStatus.speed.result.download')}
                            sub={`${formatMbps(result.downloadBytesPerSec)} · ${t('connectionStatus.speed.result.loaded', { rtt: formatLatency(result.downloadLoadedRttMs) })}`}
                            theme={theme}
                            value={formatRate(result.downloadBytesPerSec)}
                        />
                        <ResultTile
                            accent={theme.primary}
                            label={t('connectionStatus.speed.result.upload')}
                            sub={`${formatMbps(result.uploadBytesPerSec)} · ${t('connectionStatus.speed.result.loaded', { rtt: formatLatency(result.uploadLoadedRttMs) })}`}
                            theme={theme}
                            value={formatRate(result.uploadBytesPerSec)}
                        />
                        <ResultTile
                            label={t('connectionStatus.speed.result.idle')}
                            theme={theme}
                            value={formatLatency(result.idleMedianRttMs)}
                        />
                        <ResultTile
                            label={t('connectionStatus.speed.result.jitter')}
                            theme={theme}
                            value={formatLatency(result.jitterMs)}
                        />
                    </View>
                ) : null}
            </View>

            {relayConfigured ? (
                <View
                    style={[
                        styles.noteBox,
                        { backgroundColor: theme.elevated, borderColor: theme.border },
                    ]}
                    testID="connection-relay-update-note"
                >
                    <Info color={theme.muted} size={15} />
                    <Text style={[styles.noteText, { color: theme.muted }]}>
                        {t('connectionStatus.speed.relayUpdateNote')}
                    </Text>
                </View>
            ) : null}
        </Card>
    );
};

const StatChip = ({
    label,
    theme,
    value,
    valueColor,
}: {
    label: string;
    theme: MobileTheme;
    value: string;
    valueColor?: string;
}) => (
    <View style={[styles.statChip, { backgroundColor: theme.elevated, borderColor: theme.border }]}>
        <Text numberOfLines={1} style={[styles.statLabel, { color: theme.muted }]}>
            {label}
        </Text>
        <Text numberOfLines={1} style={[styles.statValue, { color: valueColor ?? theme.text }]}>
            {value}
        </Text>
    </View>
);

const ResultTile = ({
    accent,
    label,
    sub,
    theme,
    value,
}: {
    accent?: string;
    label: string;
    sub?: string;
    theme: MobileTheme;
    value: string;
}) => (
    <View
        style={[styles.resultTile, { backgroundColor: theme.elevated, borderColor: theme.border }]}
    >
        <Text numberOfLines={1} style={[styles.statLabel, { color: theme.muted }]}>
            {label}
        </Text>
        <Text numberOfLines={1} style={[styles.resultValue, { color: accent ?? theme.text }]}>
            {value}
        </Text>
        {sub ? (
            <Text numberOfLines={1} style={[styles.resultSub, { color: theme.muted }]}>
                {sub}
            </Text>
        ) : null}
    </View>
);

const styles = StyleSheet.create({
    activeTestSection: { gap: mobileSpace.sm },
    cardHeader: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: mobileSpace.sm,
        justifyContent: 'space-between',
    },
    cardTitle: { ...mobileType.bodyStrong },
    chipButton: {
        borderRadius: mobileRadius.pill,
        borderWidth: CARD_BORDER_WIDTH,
        paddingHorizontal: mobileSpace.md,
        paddingVertical: 6,
    },
    chipButtonText: { ...mobileType.caption, fontWeight: '600' },
    divider: { height: CARD_BORDER_WIDTH, width: '100%' },
    hintText: { ...mobileType.caption, fontVariant: ['tabular-nums'] },
    liveRateBox: { flex: 1, gap: 2 },
    liveRateValue: { ...mobileType.heading, fontVariant: ['tabular-nums'] },
    liveRates: { flexDirection: 'row', gap: mobileSpace.md },
    noteBox: {
        alignItems: 'flex-start',
        borderRadius: mobileRadius.sm,
        borderWidth: CARD_BORDER_WIDTH,
        flexDirection: 'row',
        gap: mobileSpace.sm,
        padding: mobileSpace.sm,
    },
    noteText: { ...mobileType.caption, flex: 1 },
    progressHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
    },
    progressLabel: { ...mobileType.caption, fontVariant: ['tabular-nums'], fontWeight: '600' },
    progressWrap: { gap: mobileSpace.xs },
    resultGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: mobileSpace.sm },
    resultSub: { ...mobileType.caption, fontVariant: ['tabular-nums'] },
    resultTile: {
        borderRadius: mobileRadius.sm,
        borderWidth: CARD_BORDER_WIDTH,
        flexBasis: '47%',
        flexGrow: 1,
        gap: 2,
        padding: mobileSpace.sm,
    },
    resultValue: { ...mobileType.bodyStrong, fontVariant: ['tabular-nums'] },
    statChip: {
        alignItems: 'center',
        borderRadius: mobileRadius.sm,
        borderWidth: CARD_BORDER_WIDTH,
        flexBasis: '18%',
        flexGrow: 1,
        gap: 1,
        paddingHorizontal: 4,
        paddingVertical: 6,
    },
    statLabel: { ...mobileType.caption },
    statRow: { flexDirection: 'row', gap: mobileSpace.xs },
    statValue: { ...mobileType.caption, fontVariant: ['tabular-nums'], fontWeight: '700' },
    subTitle: { ...mobileType.bodyStrong },
    totalText: { ...mobileType.caption, fontVariant: ['tabular-nums'] },
});

/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
