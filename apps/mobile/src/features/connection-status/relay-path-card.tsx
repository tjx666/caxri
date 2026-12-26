/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { StyleSheet, Text, View } from 'react-native';

import type { MobileConnectionDiagnostics } from '@caxri/protocol';
import { ArrowRight, Laptop, Server, Smartphone } from 'lucide-react-native';

import { Card, CARD_BORDER_WIDTH } from '../../components/card';
import { useTranslation } from '../../i18n';
import { mobileRadius, mobileSpace, mobileType } from '../../theme/scale';
import type { MobileTheme } from '../../theme/tokens';
import type { MobileClientHandshakeTiming } from '../connection/mobile-gateway-session';
import { formatBytes, formatDurationShort, formatLatency } from './chart-geometry';
import type { RelayHealthProbeResult } from './relay-health-probe';
import { TwoLegBar } from './svg-charts';

const relayStateLabelFor = (
    relayHealth: RelayHealthProbeResult | null,
    t: ReturnType<typeof useTranslation>['t'],
): string => {
    if (relayHealth === null) return t('connectionStatus.relay.stateChecking');
    if (relayHealth.kind === 'ok') return t('connectionStatus.relay.stateOk');
    if (relayHealth.reason === 'http-error')
        return t('connectionStatus.relay.error.http', { status: relayHealth.status ?? 0 });
    if (relayHealth.reason === 'timeout') return t('connectionStatus.relay.error.timeout');
    if (relayHealth.reason === 'invalid-response') return t('connectionStatus.relay.error.invalid');
    if (relayHealth.reason === 'invalid-url') return t('connectionStatus.relay.error.url');
    return t('connectionStatus.relay.error.network');
};

const relayStateColorFor = (
    relayHealth: RelayHealthProbeResult | null,
    theme: MobileTheme,
): string => {
    if (relayHealth?.kind === 'ok') return theme.success;
    if (relayHealth?.kind === 'unreachable') return theme.danger;
    return theme.muted;
};

const RelayMetricsGrid = ({
    diagnostics,
    relayHealth,
    theme,
}: {
    diagnostics: MobileConnectionDiagnostics | null;
    relayHealth: RelayHealthProbeResult | null;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const ok = relayHealth?.kind === 'ok' ? relayHealth : null;
    return (
        <View style={styles.kvGrid}>
            <KvCell
                color={relayStateColorFor(relayHealth, theme)}
                label={t('connectionStatus.relay.state')}
                theme={theme}
                value={relayStateLabelFor(relayHealth, t)}
            />
            <KvCell
                label={t('connectionStatus.relay.version')}
                theme={theme}
                value={ok ? `v${ok.protocolVersion}` : '--'}
            />
            <KvCell
                label={t('connectionStatus.relay.splices')}
                theme={theme}
                value={ok ? `${ok.connections} / ${ok.standbys}` : '--'}
            />
            <KvCell
                label={t('connectionStatus.relay.hostsPending')}
                theme={theme}
                value={ok ? `${ok.hosts} / ${ok.pending ?? 0}` : '--'}
            />
            <KvCell
                label={t('connectionStatus.relay.buffered')}
                theme={theme}
                value={ok?.bufferedBytes !== undefined ? formatBytes(ok.bufferedBytes) : '--'}
            />
            <KvCell
                label={t('connectionStatus.relay.uptime')}
                theme={theme}
                value={ok?.uptimeMs !== undefined ? formatDurationShort(ok.uptimeMs) : '--'}
            />
            {diagnostics?.relay ? (
                <>
                    <KvCell
                        label={t('connectionStatus.relay.macState')}
                        theme={theme}
                        value={t(`connectionStatus.relay.macStateValue.${diagnostics.relay.state}`)}
                    />
                    <KvCell
                        label={t('connectionStatus.relay.standby')}
                        theme={theme}
                        value={t(
                            diagnostics.relay.standbyReady
                                ? 'connectionStatus.relay.standbyReady'
                                : 'connectionStatus.relay.standbyMissing',
                        )}
                    />
                    <KvCell
                        label={t('connectionStatus.relay.macReconnects')}
                        theme={theme}
                        value={String(diagnostics.relay.reconnectCount)}
                    />
                    <KvCell
                        label={t('connectionStatus.relay.serverQueue')}
                        theme={theme}
                        value={formatBytes(diagnostics.serverBufferedBytes)}
                    />
                </>
            ) : null}
        </View>
    );
};

const HandshakeBreakdown = ({
    clientHandshake,
    serverHandshake,
    theme,
}: {
    clientHandshake?: MobileClientHandshakeTiming | null;
    serverHandshake?: MobileConnectionDiagnostics['handshake'];
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    // Prefer the phone-side total handshake duration so it aligns with grace, socket open, and Relay splice timings.
    const totalMs = clientHandshake?.handshakeMs ?? serverHandshake?.handshakeMs;
    if (totalMs === undefined) return null;
    const graceMs = serverHandshake?.clientGraceMs ?? clientHandshake?.graceMs;
    const openMs = serverHandshake?.clientOpenMs ?? clientHandshake?.openMs;
    const relayReadyMs = clientHandshake?.relayReadyMs;
    const dialMs = serverHandshake?.dialMs;
    return (
        <>
            <View style={[styles.divider, { backgroundColor: theme.border }]} />
            <Text style={[styles.sectionSubLabel, { color: theme.muted }]}>
                {t('connectionStatus.relay.handshakeTitle')}
            </Text>
            <View style={styles.kvGrid}>
                {graceMs !== undefined ? (
                    <KvCell
                        label={t('connectionStatus.relay.grace')}
                        theme={theme}
                        value={formatLatency(graceMs)}
                    />
                ) : null}
                {openMs !== undefined ? (
                    <KvCell
                        label={t('connectionStatus.relay.open')}
                        theme={theme}
                        value={formatLatency(openMs)}
                    />
                ) : null}
                {relayReadyMs !== undefined ? (
                    <KvCell
                        label={t('connectionStatus.relay.relayReady')}
                        theme={theme}
                        value={formatLatency(relayReadyMs)}
                    />
                ) : null}
                {dialMs !== undefined ? (
                    <KvCell
                        label={t('connectionStatus.relay.dial')}
                        theme={theme}
                        value={formatLatency(dialMs)}
                    />
                ) : null}
                <KvCell
                    label={t('connectionStatus.relay.handshake')}
                    theme={theme}
                    value={formatLatency(totalMs)}
                />
            </View>
        </>
    );
};

/**
 * Displays the Phone -> Relay -> Mac topology, per-leg latency breakdown, Relay health metrics, and latest reconnect
 * handshake timing breakdown.
 */
export const RelayPathCard = ({
    clientHandshake,
    diagnostics,
    relayConfigured,
    relayHealth,
    theme,
}: {
    clientHandshake?: MobileClientHandshakeTiming | null;
    diagnostics: MobileConnectionDiagnostics | null;
    relayConfigured: boolean;
    relayHealth: RelayHealthProbeResult | null;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const phoneRelayRttMs = relayHealth?.kind === 'ok' ? relayHealth.rttMs : null;
    const macRelayRttMs =
        diagnostics?.relay?.state === 'online' ? (diagnostics.relay.pingRttMs ?? null) : null;

    return (
        <Card testID="connection-relay-card" theme={theme}>
            <Text style={[styles.cardTitle, { color: theme.text }]}>
                {t('connectionStatus.relay.title')}
            </Text>

            {relayConfigured ? (
                <>
                    <View
                        style={[
                            styles.topologyBox,
                            { backgroundColor: theme.elevated, borderColor: theme.border },
                        ]}
                    >
                        <TopologyNode
                            icon={Smartphone}
                            label={t('connectionStatus.relay.phoneNode')}
                            theme={theme}
                        />
                        <View style={styles.topologyLeg}>
                            <Text style={[styles.legValue, { color: theme.primary }]}>
                                {formatLatency(phoneRelayRttMs)}
                            </Text>
                            <ArrowRight color={theme.muted} size={14} />
                        </View>
                        <TopologyNode
                            accent={relayHealth?.kind === 'ok' ? theme.success : theme.danger}
                            icon={Server}
                            label={t('connectionStatus.relay.relayNode')}
                            theme={theme}
                        />
                        <View style={styles.topologyLeg}>
                            <Text style={[styles.legValue, { color: theme.success }]}>
                                {formatLatency(macRelayRttMs)}
                            </Text>
                            <ArrowRight color={theme.muted} size={14} />
                        </View>
                        <TopologyNode
                            icon={Laptop}
                            label={t('connectionStatus.relay.macNode')}
                            theme={theme}
                        />
                    </View>
                    <TwoLegBar
                        macRelayRttMs={macRelayRttMs}
                        phoneRelayRttMs={phoneRelayRttMs}
                        theme={theme}
                    />
                    <RelayMetricsGrid
                        diagnostics={diagnostics}
                        relayHealth={relayHealth}
                        theme={theme}
                    />
                </>
            ) : (
                <Text style={[styles.tipText, { color: theme.muted }]}>
                    {t('connectionStatus.relay.directOnly')}
                </Text>
            )}

            <HandshakeBreakdown
                clientHandshake={clientHandshake}
                serverHandshake={diagnostics?.handshake}
                theme={theme}
            />
        </Card>
    );
};

const TopologyNode = ({
    accent,
    icon: Icon,
    label,
    theme,
}: {
    accent?: string;
    icon: typeof Smartphone;
    label: string;
    theme: MobileTheme;
}) => (
    <View style={styles.topologyNode}>
        <Icon color={accent ?? theme.text} size={18} />
        <Text numberOfLines={1} style={[styles.topologyLabel, { color: theme.muted }]}>
            {label}
        </Text>
    </View>
);

const KvCell = ({
    color,
    label,
    theme,
    value,
}: {
    color?: string;
    label: string;
    theme: MobileTheme;
    value: string;
}) => (
    <View style={styles.kvCell}>
        <Text numberOfLines={1} style={[styles.kvLabel, { color: theme.muted }]}>
            {label}
        </Text>
        <Text numberOfLines={1} style={[styles.kvValue, { color: color ?? theme.text }]}>
            {value}
        </Text>
    </View>
);

const styles = StyleSheet.create({
    cardTitle: { ...mobileType.bodyStrong },
    divider: { height: CARD_BORDER_WIDTH, width: '100%' },
    kvCell: { flexBasis: '47%', flexGrow: 1, gap: 2 },
    kvGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: mobileSpace.md },
    kvLabel: { ...mobileType.caption },
    kvValue: { ...mobileType.meta, fontVariant: ['tabular-nums'], fontWeight: '600' },
    legValue: { ...mobileType.caption, fontVariant: ['tabular-nums'], fontWeight: '600' },
    sectionSubLabel: { ...mobileType.section },
    tipText: { ...mobileType.caption },
    topologyBox: {
        alignItems: 'center',
        borderRadius: mobileRadius.sm,
        borderWidth: CARD_BORDER_WIDTH,
        flexDirection: 'row',
        justifyContent: 'space-between',
        paddingHorizontal: mobileSpace.md,
        paddingVertical: mobileSpace.md,
    },
    topologyLabel: { ...mobileType.caption },
    topologyLeg: { alignItems: 'center', gap: 2 },
    topologyNode: { alignItems: 'center', gap: 4, minWidth: 50 },
});

/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
