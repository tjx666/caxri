/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { StyleSheet, Text, View } from 'react-native';

import { AlertTriangle, CheckCircle2, RefreshCw, WifiOff } from 'lucide-react-native';

import { Button } from '../../components/button';
import { Card, CARD_BORDER_WIDTH } from '../../components/card';
import { useTranslation } from '../../i18n';
import { mobileRadius, mobileSpace, mobileType } from '../../theme/scale';
import type { MobileTheme } from '../../theme/tokens';
import type { MobileConnectionStatus } from '../connection/connection-state';
import type { MobileConnectionEvent } from '../connection/telemetry';
import { RoutePreferenceRow } from '../settings/route-preference-row';
import type { RttStats } from './chart-geometry';
import { formatDurationShort, formatLatency, formatRate } from './chart-geometry';
import type { ConnectionDiagnosis, StabilitySegmentKind } from './diagnosis';
import { connectionEventTag, formatEventClock } from './diagnosis';
import { StabilityStrip } from './svg-charts';

const statusLabelKey = (status: MobileConnectionStatus) => {
    switch (status) {
        case 'connected':
            return 'connectionStatus.status.connected';
        case 'connecting':
            return 'connectionStatus.status.connecting';
        case 'stale':
            return 'connectionStatus.status.stale';
        case 'revoked':
            return 'connectionStatus.status.revoked';
        case 'unpaired':
            return 'connectionStatus.status.unpaired';
        case 'unverified':
            return 'connectionStatus.status.unverified';
        case 'version-mismatch':
            return 'connectionStatus.status.versionMismatch';
        case 'storage-error':
            return 'connectionStatus.status.storageError';
        default:
            return 'connectionStatus.status.booting';
    }
};

export const DiagnosisCard = ({
    diagnosis,
    theme,
}: {
    diagnosis: ConnectionDiagnosis;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const Icon =
        diagnosis.severity === 'error'
            ? WifiOff
            : diagnosis.severity === 'warn'
              ? AlertTriangle
              : CheckCircle2;
    const iconColor =
        diagnosis.severity === 'error'
            ? theme.danger
            : diagnosis.severity === 'warn'
              ? theme.warning
              : theme.success;
    const tone = diagnosis.severity === 'error' ? 'danger' : 'default';
    return (
        <Card
            accessibilityRole={diagnosis.severity === 'error' ? 'alert' : undefined}
            testID="connection-diagnosis-card"
            theme={theme}
            tone={tone}
        >
            <View style={styles.diagHeader}>
                <Icon color={iconColor} size={20} strokeWidth={2.2} />
                <Text style={[styles.diagTitle, { color: theme.text }]}>
                    {t(diagnosis.titleKey, diagnosis.params)}
                </Text>
            </View>
            <Text style={[styles.bodyMuted, { color: theme.text }]}>
                {t(diagnosis.detailKey, diagnosis.params)}
            </Text>
            <Text style={[styles.tipText, { color: theme.muted }]}>{t(diagnosis.tipKey)}</Text>
        </Card>
    );
};

export const OverviewCard = ({
    canReconnect = true,
    currentDownBps,
    currentUpBps,
    endpoint,
    isReconnecting = false,
    networkLabel,
    onReconnect,
    reconnectCount,
    route,
    rttStats,
    status,
    theme,
    uptimeMs,
}: {
    canReconnect?: boolean;
    currentDownBps: number;
    currentUpBps: number;
    endpoint: string | null;
    isReconnecting?: boolean;
    networkLabel: string;
    onReconnect: () => void;
    reconnectCount: number;
    route: 'direct' | 'relay' | null;
    rttStats: RttStats;
    status: MobileConnectionStatus;
    theme: MobileTheme;
    uptimeMs: number | null;
}) => {
    const { t } = useTranslation();
    const isConnected = status === 'connected';
    const statusColor = isConnected
        ? theme.success
        : status === 'connecting' || status === 'stale'
          ? theme.warning
          : theme.danger;
    const routeLabel = t(
        route === 'direct'
            ? 'connectionStatus.route.direct'
            : route === 'relay'
              ? 'connectionStatus.route.relay'
              : 'connectionStatus.route.none',
    );
    const lossPercent = Math.round(rttStats.lossRatio * 100);

    return (
        <Card padded={false} testID="connection-overview-card" theme={theme}>
            <View style={styles.overviewBody}>
                <View style={styles.badgeRow}>
                    <View
                        style={[
                            styles.statusPill,
                            { backgroundColor: theme.elevated, borderColor: theme.border },
                        ]}
                    >
                        <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
                        <Text style={[styles.pillText, { color: theme.text }]}>
                            {t(statusLabelKey(status))}
                        </Text>
                    </View>
                    <View
                        style={[
                            styles.routePill,
                            { backgroundColor: theme.elevated, borderColor: theme.border },
                        ]}
                    >
                        <Text style={[styles.pillText, { color: theme.primary }]}>
                            {routeLabel}
                        </Text>
                    </View>
                    <View
                        style={[
                            styles.routePill,
                            { backgroundColor: theme.elevated, borderColor: theme.border },
                        ]}
                    >
                        <Text style={[styles.pillText, { color: theme.muted }]}>
                            {networkLabel}
                        </Text>
                    </View>
                </View>

                <View style={styles.endpointRow}>
                    <Text style={[styles.endpointLabel, { color: theme.muted }]}>
                        {t('connectionStatus.overview.endpoint')}
                    </Text>
                    <Text
                        numberOfLines={1}
                        style={[styles.endpointValue, { color: theme.text }]}
                        testID="connection-endpoint-value"
                    >
                        {endpoint ?? t('connectionStatus.overview.noEndpoint')}
                    </Text>
                </View>

                <View style={styles.kpiGrid}>
                    <KpiTile
                        label={t('connectionStatus.kpi.rtt')}
                        theme={theme}
                        value={formatLatency(rttStats.currentMs)}
                    />
                    <KpiTile
                        label={t('connectionStatus.kpi.jitterLoss')}
                        theme={theme}
                        value={`${formatLatency(rttStats.jitterMs)} · ${lossPercent}%`}
                    />
                    <KpiTile
                        label={t('connectionStatus.kpi.traffic')}
                        theme={theme}
                        value={`${formatRate(currentDownBps)} / ${formatRate(currentUpBps)}`}
                    />
                    <KpiTile
                        label={t('connectionStatus.kpi.uptime')}
                        theme={theme}
                        value={t('connectionStatus.kpi.uptimeValue', {
                            duration: formatDurationShort(uptimeMs),
                            count: reconnectCount,
                        })}
                    />
                </View>

                {canReconnect ? (
                    <Button
                        icon={RefreshCw}
                        isBusy={isReconnecting}
                        label={t('connectionStatus.reconnect')}
                        onPress={onReconnect}
                        testID="connection-reconnect-button"
                        theme={theme}
                        variant={isConnected ? 'outline' : 'primary'}
                    />
                ) : null}
            </View>
            <View style={[styles.divider, { backgroundColor: theme.border }]} />
            <RoutePreferenceRow isLast theme={theme} />
        </Card>
    );
};

export const EventsCard = ({
    events,
    segments,
    theme,
}: {
    events: readonly MobileConnectionEvent[];
    segments: readonly StabilitySegmentKind[];
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const recent: Array<{ event: MobileConnectionEvent; key: string }> = [];
    const seenCounts = new Map<string, number>();
    for (let index = events.length - 1; index >= 0 && recent.length < 10; index -= 1) {
        const event = events[index];
        const baseKey = `${event.at}-${event.kind}-${event.route ?? ''}-${event.reason ?? ''}`;
        const occurrence = (seenCounts.get(baseKey) ?? 0) + 1;
        seenCounts.set(baseKey, occurrence);
        recent.push({ event, key: `${baseKey}-${occurrence}` });
    }
    const dotColor = (kind: MobileConnectionEvent['kind']): string => {
        if (kind === 'connected') return theme.success;
        if (kind === 'route-upgrade' || kind === 'reconnecting') return theme.warning;
        return theme.danger;
    };
    return (
        <Card testID="connection-events-card" theme={theme}>
            <Text style={[styles.cardTitle, { color: theme.text }]}>
                {t('connectionStatus.events.title')}
            </Text>
            <StabilityStrip segments={segments} theme={theme} />
            {recent.length === 0 ? (
                <Text style={[styles.tipText, { color: theme.muted }]}>
                    {t('connectionStatus.events.empty')}
                </Text>
            ) : (
                <View style={styles.eventList}>
                    {recent.map(({ event, key }, position) => {
                        const tag = connectionEventTag(event);
                        return (
                            <View
                                key={key}
                                style={[
                                    styles.eventRow,
                                    position > 0 && {
                                        borderTopColor: theme.border,
                                        borderTopWidth: CARD_BORDER_WIDTH,
                                    },
                                ]}
                            >
                                <Text style={[styles.eventClock, { color: theme.muted }]}>
                                    {formatEventClock(event.at)}
                                </Text>
                                <View
                                    style={[
                                        styles.eventDot,
                                        { backgroundColor: dotColor(event.kind) },
                                    ]}
                                />
                                <Text
                                    numberOfLines={1}
                                    style={[styles.eventText, { color: theme.text }]}
                                >
                                    {t(`connectionStatus.events.kind.${event.kind}`)}
                                </Text>
                                {tag ? (
                                    <Text
                                        numberOfLines={1}
                                        style={[
                                            styles.eventTag,
                                            { backgroundColor: theme.elevated, color: theme.muted },
                                        ]}
                                    >
                                        {'key' in tag ? t(tag.key) : tag.raw}
                                    </Text>
                                ) : null}
                            </View>
                        );
                    })}
                </View>
            )}
        </Card>
    );
};

const KpiTile = ({ label, theme, value }: { label: string; theme: MobileTheme; value: string }) => (
    <View style={[styles.kpiTile, { backgroundColor: theme.elevated, borderColor: theme.border }]}>
        <Text numberOfLines={1} style={[styles.kpiLabel, { color: theme.muted }]}>
            {label}
        </Text>
        <Text numberOfLines={1} style={[styles.kpiValue, { color: theme.text }]}>
            {value}
        </Text>
    </View>
);

const styles = StyleSheet.create({
    badgeRow: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: mobileSpace.sm },
    bodyMuted: { ...mobileType.meta },
    cardTitle: { ...mobileType.bodyStrong },
    diagHeader: { alignItems: 'center', flexDirection: 'row', gap: mobileSpace.sm },
    diagTitle: { ...mobileType.heading, flex: 1 },
    divider: { height: CARD_BORDER_WIDTH, width: '100%' },
    endpointLabel: { ...mobileType.caption },
    endpointRow: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: mobileSpace.sm,
        justifyContent: 'space-between',
    },
    endpointValue: {
        ...mobileType.caption,
        flex: 1,
        fontVariant: ['tabular-nums'],
        textAlign: 'right',
    },
    eventClock: { ...mobileType.caption, fontVariant: ['tabular-nums'], width: 62 },
    eventDot: { borderRadius: 4, height: 8, width: 8 },
    eventList: { marginTop: mobileSpace.xs },
    eventRow: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: mobileSpace.sm,
        paddingVertical: mobileSpace.sm,
    },
    eventTag: {
        ...mobileType.caption,
        borderRadius: mobileRadius.sm,
        maxWidth: 132,
        overflow: 'hidden',
        paddingHorizontal: 6,
        paddingVertical: 2,
    },
    eventText: { ...mobileType.meta, flex: 1 },
    kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: mobileSpace.sm },
    kpiLabel: { ...mobileType.caption },
    kpiTile: {
        borderRadius: mobileRadius.sm,
        borderWidth: CARD_BORDER_WIDTH,
        flexBasis: '47%',
        flexGrow: 1,
        gap: 2,
        paddingHorizontal: mobileSpace.md,
        paddingVertical: mobileSpace.sm,
    },
    kpiValue: { ...mobileType.bodyStrong, fontVariant: ['tabular-nums'] },
    overviewBody: { gap: mobileSpace.md, padding: mobileSpace.md },
    pillText: { ...mobileType.caption, fontWeight: '600' },
    routePill: {
        borderRadius: mobileRadius.pill,
        borderWidth: CARD_BORDER_WIDTH,
        paddingHorizontal: mobileSpace.sm,
        paddingVertical: 3,
    },
    statusDot: { borderRadius: 4, height: 8, width: 8 },
    statusPill: {
        alignItems: 'center',
        borderRadius: mobileRadius.pill,
        borderWidth: CARD_BORDER_WIDTH,
        flexDirection: 'row',
        gap: 6,
        paddingHorizontal: mobileSpace.sm,
        paddingVertical: 3,
    },
    tipText: { ...mobileType.caption },
});

/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
