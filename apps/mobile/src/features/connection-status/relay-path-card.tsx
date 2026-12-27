/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { MobileConnectionDiagnostics } from '@caxri/protocol';
import {
    ArrowLeftRight,
    ChevronDown,
    ChevronUp,
    Laptop,
    Server,
    Smartphone,
} from 'lucide-react-native';

import { Card, CARD_BORDER_WIDTH } from '../../components/card';
import { useTranslation } from '../../i18n';
import {
    mobileControl,
    mobileRadius,
    mobileSpace,
    mobileType,
    PRESSED_OPACITY,
} from '../../theme/scale';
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
    // Keep every field from one side so grace, open, and Relay splice timings add up coherently.
    const totalMs = clientHandshake?.handshakeMs ?? serverHandshake?.handshakeMs;
    if (totalMs === undefined) return null;
    const rawGraceMs = clientHandshake ? clientHandshake.graceMs : serverHandshake?.clientGraceMs;
    const graceMs =
        rawGraceMs !== undefined && rawGraceMs > 0 && rawGraceMs <= totalMs
            ? rawGraceMs
            : undefined;
    const openMs = clientHandshake ? clientHandshake.openMs : serverHandshake?.clientOpenMs;
    const relayReadyMs = clientHandshake?.relayReadyMs;
    const dialMs =
        serverHandshake?.dialMs !== undefined && serverHandshake.dialMs > 0
            ? serverHandshake.dialMs
            : undefined;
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
    isDiagnosticsError = false,
    isHealthError = false,
    relayConfigured,
    relayHealth,
    theme,
}: {
    clientHandshake?: MobileClientHandshakeTiming | null;
    diagnostics: MobileConnectionDiagnostics | null;
    isDiagnosticsError?: boolean;
    isHealthError?: boolean;
    relayConfigured: boolean;
    relayHealth: RelayHealthProbeResult | null;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);
    const phoneRelayRttMs = relayHealth?.kind === 'ok' ? relayHealth.rttMs : null;
    const macRelayRttMs =
        diagnostics?.relay?.state === 'online' ? (diagnostics.relay.pingRttMs ?? null) : null;
    const hasHandshake =
        clientHandshake?.handshakeMs !== undefined ||
        diagnostics?.handshake?.handshakeMs !== undefined;
    const hasTechnicalDetails = relayConfigured || hasHandshake;
    const phoneLegA11y =
        phoneRelayRttMs !== null
            ? t('connectionStatus.relay.topologyLegLabel', {
                  leg: t('connectionStatus.relay.legPhone'),
                  rtt: formatLatency(phoneRelayRttMs),
              })
            : t('connectionStatus.relay.topologyLegUnavailable', {
                  leg: t('connectionStatus.relay.legPhone'),
              });
    const macLegA11y =
        macRelayRttMs !== null
            ? t('connectionStatus.relay.topologyLegLabel', {
                  leg: t('connectionStatus.relay.legMac'),
                  rtt: formatLatency(macRelayRttMs),
              })
            : t('connectionStatus.relay.topologyLegUnavailable', {
                  leg: t('connectionStatus.relay.legMac'),
              });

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
                        <View
                            accessibilityLabel={phoneLegA11y}
                            accessible
                            style={styles.topologyLeg}
                        >
                            <Text style={[styles.legValue, { color: theme.primary }]}>
                                {formatLatency(phoneRelayRttMs)}
                            </Text>
                            <ArrowLeftRight color={theme.muted} size={14} />
                        </View>
                        <TopologyNode
                            accent={relayHealth?.kind === 'ok' ? theme.success : theme.danger}
                            icon={Server}
                            label={t('connectionStatus.relay.relayNode')}
                            theme={theme}
                        />
                        <View accessibilityLabel={macLegA11y} accessible style={styles.topologyLeg}>
                            <Text style={[styles.legValue, { color: theme.success }]}>
                                {formatLatency(macRelayRttMs)}
                            </Text>
                            <ArrowLeftRight color={theme.muted} size={14} />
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
                </>
            ) : (
                <Text style={[styles.tipText, { color: theme.muted }]}>
                    {t('connectionStatus.relay.directOnly')}
                </Text>
            )}

            {isHealthError ? (
                <Text style={[styles.tipText, { color: theme.danger }]}>
                    {t('connectionStatus.relay.healthError')}
                </Text>
            ) : null}
            {isDiagnosticsError ? (
                <Text style={[styles.tipText, { color: theme.danger }]}>
                    {t('connectionStatus.relay.diagnosticsError')}
                </Text>
            ) : null}

            {hasTechnicalDetails ? (
                <>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: showTechnicalDetails }}
                        onPress={() => setShowTechnicalDetails((current) => !current)}
                        style={({ pressed }) => [
                            styles.disclosureRow,
                            {
                                borderTopColor: theme.border,
                                opacity: pressed ? PRESSED_OPACITY : 1,
                            },
                        ]}
                        testID="connection-technical-details-toggle"
                    >
                        <Text style={[styles.disclosureLabel, { color: theme.text }]}>
                            {t('connectionStatus.relay.technicalDetails')}
                        </Text>
                        {showTechnicalDetails ? (
                            <ChevronUp color={theme.muted} size={16} />
                        ) : (
                            <ChevronDown color={theme.muted} size={16} />
                        )}
                    </Pressable>
                    {showTechnicalDetails ? (
                        <View style={styles.detailsBody}>
                            {relayConfigured ? (
                                <RelayMetricsGrid
                                    diagnostics={diagnostics}
                                    relayHealth={relayHealth}
                                    theme={theme}
                                />
                            ) : null}
                            <HandshakeBreakdown
                                clientHandshake={clientHandshake}
                                serverHandshake={diagnostics?.handshake}
                                theme={theme}
                            />
                        </View>
                    ) : null}
                </>
            ) : null}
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
    detailsBody: { gap: mobileSpace.md },
    disclosureLabel: { ...mobileType.meta, flex: 1, fontWeight: '600' },
    disclosureRow: {
        alignItems: 'center',
        borderTopWidth: CARD_BORDER_WIDTH,
        flexDirection: 'row',
        justifyContent: 'space-between',
        minHeight: mobileControl.row,
    },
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
