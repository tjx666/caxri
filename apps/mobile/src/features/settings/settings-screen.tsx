/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useLocalSearchParams, useRouter } from 'expo-router';
import { Unlink } from 'lucide-react-native';

import { Button } from '../../components/button';
import { ConfirmSheet } from '../../components/confirm-sheet';
import { ScreenHeader } from '../../components/screen-header';
import { useTranslation } from '../../i18n';
import { mobileSpace } from '../../theme/scale';
import { useMobileTheme } from '../../theme/use-mobile-theme';
import { useConfirmForgetComputer } from '../connection/hooks/use-confirm-forget-computer';
import { useMobileClient } from '../connection/mobile-client-provider';
import { desktopUpdateView } from '../desktop-update/desktop-update-model';
import { DesktopUpdateRows } from '../desktop-update/desktop-update-rows';
import { useDesktopUpdate } from '../desktop-update/use-desktop-update';
import { isTermuxSupported } from '../device-actions/termux-native';
import { TermuxSettingRow } from '../device-actions/termux-setting-row';
import { useHostSessions } from '../sessions/components/host-sessions-provider';
import { allMobileSessions } from '../sessions/hooks/use-session-polling';
import { ComputerRenameSheet } from './computer-rename-sheet';
import { RoutePreferenceRow } from './route-preference-row';
import { SettingsAboutSection } from './settings-about-section';
import { connectionStatusView, deviceRoleDetails } from './settings-model';
import { SettingsRow, SettingsSection } from './settings-rows';

/**
 * Device-level facts and the one destructive device action. The phone has no appearance settings yet: it follows the
 * Desktop dark theme on purpose.
 */
export const SettingsScreen = () => {
    const router = useRouter();
    const { 'host-id': hostId } = useLocalSearchParams<{ 'host-id': string }>();
    const theme = useMobileTheme();
    const { t } = useTranslation();
    const { relayFailure, route, status } = useMobileClient();
    const connection = connectionStatusView(status, route, relayFailure, t);
    const { sessions } = useHostSessions();
    const role = sessions.deviceRole ? deviceRoleDetails(sessions.deviceRole, t) : null;
    const forget = useConfirmForgetComputer();
    const [isRenaming, setIsRenaming] = useState(false);
    const canRename = sessions.deviceRole === 'control';
    const desktopUpdate = useDesktopUpdate(sessions.deviceRole === 'control');
    const desktopUpdateRows = desktopUpdate.isObservable
        ? desktopUpdateView(desktopUpdate.result, desktopUpdate.phase, t)
        : null;
    const workingSessionTitles = useMemo(
        () =>
            allMobileSessions(sessions.sections)
                .filter((session) => session.group === 'working')
                .map((session) => session.title),
        [sessions.sections],
    );
    return (
        <SafeAreaView
            edges={['top', 'right', 'bottom', 'left']}
            style={[styles.root, { backgroundColor: theme.background }]}
            testID="settings-screen"
        >
            <ScreenHeader
                leading="back"
                leadingLabel={t('settings.back')}
                leadingTestID="settings-back"
                onLeading={() => router.back()}
                theme={theme}
                title={t('settings.title')}
            />
            <ScrollView contentContainerStyle={styles.content}>
                <SettingsSection theme={theme} title={t('settings.section.computer')}>
                    <SettingsRow
                        {...(canRename && {
                            accessibilityHint: t('settings.rename.hint'),
                            onPress: () => setIsRenaming(true),
                            showsChevron: true,
                        })}
                        label={t('settings.name')}
                        testID="settings-computer-name"
                        theme={theme}
                        value={sessions.hostDisplayName}
                    />
                    <SettingsRow
                        accessibilityHint={t('settings.status.hint')}
                        detail={connection.detail}
                        isLast={!desktopUpdateRows}
                        label={t('settings.status')}
                        onPress={() =>
                            router.navigate(`/h/${encodeURIComponent(hostId)}/connection`)
                        }
                        showsChevron
                        testID="settings-connection-status"
                        theme={theme}
                        value={connection.value}
                        valueColor={status === 'connected' ? theme.success : theme.muted}
                    />
                    {desktopUpdateRows ? (
                        <DesktopUpdateRows
                            desktopUpdate={desktopUpdate}
                            theme={theme}
                            view={desktopUpdateRows}
                            workingSessionTitles={workingSessionTitles}
                        />
                    ) : null}
                </SettingsSection>
                <SettingsSection theme={theme} title={t('settings.section.thisDevice')}>
                    <SettingsRow
                        detail={role?.description}
                        label={t('settings.access')}
                        testID="settings-access-level"
                        theme={theme}
                        value={role?.label ?? t('settings.unknown')}
                    />
                    <RoutePreferenceRow isLast={!isTermuxSupported} theme={theme} />
                    {isTermuxSupported ? <TermuxSettingRow theme={theme} /> : null}
                </SettingsSection>
                <SettingsAboutSection theme={theme} />
                <Button
                    accessibilityHint={t('settings.forgetComputerHint')}
                    icon={Unlink}
                    label={t('settings.forgetComputer')}
                    onPress={forget.open}
                    testID="forget-this-computer-action"
                    theme={theme}
                    variant="danger"
                />
            </ScrollView>
            {isRenaming ? (
                <ComputerRenameSheet
                    currentName={sessions.hostDisplayName}
                    onClose={() => setIsRenaming(false)}
                    theme={theme}
                />
            ) : null}
            {forget.isOpen ? (
                <ConfirmSheet
                    confirmLabel={t('connection.forget.confirm')}
                    detail={t('connection.forget.message', { host: sessions.hostDisplayName })}
                    onClose={forget.close}
                    onConfirm={forget.confirm}
                    testID="forget-computer-sheet"
                    theme={theme}
                    title={t('connection.forget.title')}
                    tone="danger"
                />
            ) : null}
        </SafeAreaView>
    );
};

const styles = StyleSheet.create({
    root: { flex: 1 },
    content: {
        alignSelf: 'center',
        gap: mobileSpace.xl,
        maxWidth: 680,
        paddingBottom: mobileSpace.xxl,
        paddingHorizontal: mobileSpace.lg,
        paddingTop: mobileSpace.sm,
        width: '100%',
    },
});

/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
