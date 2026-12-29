/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useRouter } from 'expo-router';

import { ScreenHeader } from '../../components/screen-header';
import { useTranslation } from '../../i18n';
import { mobileSpace } from '../../theme/scale';
import { useMobileTheme } from '../../theme/use-mobile-theme';
import { LatencyCard, SpeedCard } from './metrics-cards';
import { RelayPathCard } from './relay-path-card';
import { DiagnosisCard, EventsCard, OverviewCard } from './status-cards';
import { useConnectionStatus } from './use-connection-status';

/**
 * Live diagnostics screen for Relay server health, segmented latency, throughput history, recent disconnect reasons,
 * and an on-demand speed test. Accessible to every paired device role from both the Session home menu and Settings.
 */
export const ConnectionStatusScreen = () => {
    const router = useRouter();
    const theme = useMobileTheme();
    const { t } = useTranslation();
    const state = useConnectionStatus();
    const [isPulling, setIsPulling] = useState(false);

    const onRefresh = useCallback(() => {
        setIsPulling(true);
        void state.refreshAll().finally(() => setIsPulling(false));
    }, [state]);

    const routeLabel = t(
        state.route === 'direct'
            ? 'connectionStatus.route.direct'
            : state.route === 'relay'
              ? 'connectionStatus.route.relay'
              : 'connectionStatus.route.none',
    );

    return (
        <SafeAreaView
            edges={['top', 'right', 'bottom', 'left']}
            style={[styles.root, { backgroundColor: theme.background }]}
            testID="connection-status-screen"
        >
            <ScreenHeader
                leading="back"
                leadingLabel={t('connectionStatus.back')}
                leadingTestID="connection-status-back"
                onLeading={() => router.back()}
                subtitle={
                    state.isConnected
                        ? t('connectionStatus.subtitle.connected', { route: routeLabel })
                        : t(
                              state.relayConfigured
                                  ? 'connectionStatus.subtitle.offlineRelay'
                                  : 'connectionStatus.subtitle.offlineDirect',
                          )
                }
                theme={theme}
                title={t('connectionStatus.title')}
            />
            <ScrollView
                contentContainerStyle={styles.content}
                refreshControl={
                    <RefreshControl
                        onRefresh={onRefresh}
                        refreshing={isPulling}
                        tintColor={theme.muted}
                    />
                }
                testID="connection-status-scroll"
            >
                <DiagnosisCard diagnosis={state.diagnosis} theme={theme} />
                <OverviewCard
                    canReconnect={state.canReconnect}
                    currentDownBps={state.currentDownBps}
                    currentUpBps={state.currentUpBps}
                    endpoint={state.endpoint}
                    isReconnecting={state.isReconnecting}
                    networkLabel={t(state.networkKey)}
                    onReconnect={state.handleReconnect}
                    reconnectCount={state.reconnectCount}
                    route={state.route}
                    rttStats={state.rttStats}
                    status={state.status}
                    theme={theme}
                    uptimeMs={state.uptimeMs}
                />
                <LatencyCard
                    isConnected={state.isConnected}
                    isProbing={state.isProbing}
                    onProbe={() => {
                        void state.runManualProbe();
                    }}
                    phoneRelayRttMs={state.phoneRelayRttMs}
                    rttSamples={state.rttSeries}
                    rttStats={state.rttStats}
                    theme={theme}
                />
                <SpeedCard
                    currentDownBps={state.currentDownBps}
                    currentUpBps={state.currentUpBps}
                    downSeries={state.downSeries}
                    isConnected={state.isConnected}
                    onStartSpeedTest={state.startSpeedTest}
                    onStopSpeedTest={state.stopSpeedTest}
                    relayConfigured={state.relayConfigured}
                    sessionBytesDown={state.sessionBytesDown}
                    sessionBytesUp={state.sessionBytesUp}
                    speedTest={state.speedTest}
                    theme={theme}
                    upSeries={state.upSeries}
                />
                <RelayPathCard
                    clientHandshake={state.clientHandshake}
                    diagnostics={state.diagnostics}
                    isDiagnosticsError={state.isDiagnosticsError}
                    isHealthError={state.isHealthError}
                    relayConfigured={state.relayConfigured}
                    relayHealth={state.relayHealth}
                    theme={theme}
                />
                <EventsCard
                    events={state.events}
                    segments={state.stabilitySegments}
                    theme={theme}
                />
            </ScrollView>
        </SafeAreaView>
    );
};

const styles = StyleSheet.create({
    root: { flex: 1 },
    content: {
        alignSelf: 'center',
        gap: mobileSpace.lg,
        maxWidth: 680,
        paddingBottom: mobileSpace.xxl,
        paddingHorizontal: mobileSpace.lg,
        paddingTop: mobileSpace.sm,
        width: '100%',
    },
});

/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
