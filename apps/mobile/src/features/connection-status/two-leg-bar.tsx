/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { StyleSheet, View } from 'react-native';

import { useTranslation } from '../../i18n';
import { mobileSpace } from '../../theme/scale';
import type { MobileTheme } from '../../theme/tokens';
import { formatLatency } from './chart-geometry';
import { LegendItem } from './svg-charts';

const computeTwoLegModel = (
    phoneRelayRttMs: number | null,
    macRelayRttMs: number | null,
    theme: MobileTheme,
    t: ReturnType<typeof useTranslation>['t'],
) => {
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
    const phoneName = t('connectionStatus.relay.legPhone');
    const macName = t('connectionStatus.relay.legMac');
    const phoneLabel =
        phoneRelayRttMs !== null
            ? `${phoneName} · ${formatLatency(phoneRelayRttMs)}${isPhoneSlow ? slowSuffix : ''}`
            : phoneName;
    const macLabel =
        macRelayRttMs !== null
            ? `${macName} · ${formatLatency(macRelayRttMs)}${isMacSlow ? slowSuffix : ''}`
            : macName;
    const a11yLabel = hasSamples
        ? `${phoneRelayRttMs !== null ? phoneLabel : t('connectionStatus.relay.topologyLegUnavailable', { leg: phoneName })}; ${macRelayRttMs !== null ? macLabel : t('connectionStatus.relay.topologyLegUnavailable', { leg: macName })}`
        : t('connectionStatus.chart.a11y.twoLegEmpty');
    return {
        a11yLabel,
        hasSamples,
        macColor,
        macLabel,
        macShare,
        phoneColor,
        phoneLabel,
        phoneShare,
    };
};

/**
 * Displays the proportional Phone <-> Relay <-> Mac latency bar with accessible text labels and a neutral empty track.
 */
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
    const model = computeTwoLegModel(phoneRelayRttMs, macRelayRttMs, theme, t);

    return (
        <View accessibilityLabel={model.a11yLabel} accessible style={styles.wrap}>
            <View style={[styles.track, { backgroundColor: theme.elevated }]}>
                {model.hasSamples ? (
                    <>
                        <View
                            style={[
                                styles.fill,
                                { backgroundColor: model.phoneColor, flex: model.phoneShare },
                            ]}
                        />
                        <View
                            style={[
                                styles.fill,
                                { backgroundColor: model.macColor, flex: model.macShare },
                            ]}
                        />
                    </>
                ) : (
                    <View style={[styles.fill, { backgroundColor: theme.border, flex: 1 }]} />
                )}
            </View>
            <View style={styles.labels}>
                <LegendItem
                    color={model.hasSamples ? model.phoneColor : theme.muted}
                    label={model.phoneLabel}
                    theme={theme}
                />
                <LegendItem
                    color={model.hasSamples ? model.macColor : theme.muted}
                    label={model.macLabel}
                    theme={theme}
                />
            </View>
        </View>
    );
};

const styles = StyleSheet.create({
    fill: { height: 8 },
    labels: {
        alignItems: 'center',
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: mobileSpace.sm,
        justifyContent: 'space-between',
    },
    track: {
        borderRadius: 4,
        flexDirection: 'row',
        gap: 2,
        height: 8,
        overflow: 'hidden',
        width: '100%',
    },
    wrap: { gap: mobileSpace.xs },
});
/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
