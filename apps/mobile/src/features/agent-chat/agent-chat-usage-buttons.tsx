/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { StyleSheet, Text, View } from 'react-native';

import type { AgentChatModelSwitchState } from '@caxri/protocol';

import { Button } from '../../components/button';
import { useTranslation } from '../../i18n';
import { mobileSpace, mobileType } from '../../theme/scale';
import type { MobileTheme } from '../../theme/tokens';
import type { AgentChatUsageAction, AgentChatUsageButton } from './agent-chat-usage-actions';
import { AGENT_CHAT_USAGE_ACTION_IDS } from './agent-chat-usage-actions';

const MODEL_SWITCH_ACTIONS = new Set<AgentChatUsageAction>([
    'compactAndSwitch',
    'continueWithModel',
    'switchModel',
]);

/**
 * A usage card's buttons, wrapping onto a second line on a narrow phone. While this device cannot act (no reply access,
 * offline) every button is disabled and the reason sits beneath them, so a disabled button never stands unexplained.
 * While `modelSwitch` runs in the background, the switch button reflects its phase and sibling buttons wait.
 */
export const AgentChatUsageButtons = ({
    blockedReason,
    buttons,
    modelSwitch,
    onPress,
    pending,
    provider,
    testID,
    theme,
}: {
    blockedReason: string | undefined;
    buttons: readonly AgentChatUsageButton[];
    modelSwitch?: AgentChatModelSwitchState;
    onPress: (button: AgentChatUsageButton) => void;
    pending: AgentChatUsageAction | undefined;
    /**
     * The Agent's name, for the hints that say whose allowance an action spends, and the model group's name where the
     * usage reading names none.
     */
    provider: string;
    testID: string;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    if (buttons.length === 0) return null;
    const bypassButton = buttons.find((button) => button.action === 'bypassUsageGuard');
    const bypassScope = bypassButton?.hint
        ? t('chat.usageGuard.bypassScope', {
              action: t(bypassButton.label),
              detail: t(bypassButton.hint, {
                  group: provider,
                  provider,
                  ...bypassButton.params,
              }),
          })
        : undefined;
    return (
        <View style={styles.root}>
            <View style={styles.row}>
                {buttons.map((button) => {
                    const parameters = { group: provider, provider, ...button.params };
                    const isSwitchAction = MODEL_SWITCH_ACTIONS.has(button.action);
                    const isBusy =
                        pending === button.action || (isSwitchAction && modelSwitch !== undefined);
                    const switchModel = modelSwitch?.targetModelLabel ?? parameters.model;
                    let label = t(button.label, parameters);
                    if (isSwitchAction && modelSwitch && switchModel) {
                        label = t(
                            modelSwitch.phase === 'switching'
                                ? 'chat.usageGuard.switchingTo'
                                : 'chat.usageGuard.waitingToSwitch',
                            { model: switchModel },
                        );
                    } else if (isBusy && button.busyLabel) {
                        label = t(button.busyLabel);
                    }
                    return (
                        <Button
                            accessibilityHint={button.hint ? t(button.hint, parameters) : undefined}
                            isBusy={isBusy}
                            isDisabled={
                                blockedReason !== undefined ||
                                (pending !== undefined && pending !== button.action) ||
                                (modelSwitch !== undefined && !isSwitchAction)
                            }
                            key={button.action}
                            label={label}
                            maxLines={isSwitchAction ? 2 : 1}
                            onPress={() => onPress(button)}
                            style={
                                isSwitchAction && buttons.length > 1 ? styles.fullWidth : undefined
                            }
                            testID={`${testID}-${AGENT_CHAT_USAGE_ACTION_IDS[button.action]}`}
                            theme={theme}
                            variant={button.variant ?? (button.isPrimary ? 'primary' : 'outline')}
                        />
                    );
                })}
            </View>
            {bypassScope ? (
                <Text
                    style={[styles.reason, { color: theme.muted }]}
                    testID={`${testID}-bypass-scope`}
                >
                    {bypassScope}
                </Text>
            ) : null}
            {blockedReason ? (
                <Text style={[styles.reason, { color: theme.muted }]} testID={`${testID}-blocked`}>
                    {blockedReason}
                </Text>
            ) : null}
        </View>
    );
};

const styles = StyleSheet.create({
    root: { gap: mobileSpace.xs },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: mobileSpace.sm },
    fullWidth: { width: '100%' },
    reason: mobileType.caption,
});
/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
