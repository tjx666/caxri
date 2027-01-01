import { useRef } from 'react';
import type { HostInstance } from 'react-native';
import { Image, StyleSheet, Text, View } from 'react-native';

import {
    Activity,
    Archive,
    EllipsisVertical,
    FolderPlus,
    Gauge,
    History,
    Pencil,
    Radio,
    Search,
    Settings,
} from 'lucide-react-native';

import caxriLogo from '../../../assets/caxri-logo.png';
import { IconButton } from '../../../components/icon-button';
import { PopoverAction, PopoverDivider, PopoverMenu } from '../../../components/popover-menu';
import { usePopoverAnchor } from '../../../components/use-popover-anchor';
import { useTranslation } from '../../../i18n';
import { mobileSpace, mobileType } from '../../../theme/scale';
import type { MobileTheme } from '../../../theme/tokens';
import { BotInboxHomeEntry } from '../../bot-inbox/bot-inbox-home-entry';
import type { useSessionPolling } from '../hooks/use-session-polling';
import { ProjectFilterChips } from './project-filter-chips';

type Project = ReturnType<typeof useSessionPolling>['projects'][number];

const styles = StyleSheet.create({
    header: {
        alignItems: 'center',
        flexDirection: 'row',
        paddingLeft: mobileSpace.lg,
        paddingRight: mobileSpace.xs,
        paddingTop: mobileSpace.sm,
    },
    hostName: {
        ...mobileType.heading,
        flex: 1,
        marginLeft: mobileSpace.sm,
    },
    logo: { height: 28, width: 27 },
    filters: { paddingBottom: mobileSpace.xs },
    menuCaption: {
        ...mobileType.meta,
        paddingBottom: mobileSpace.sm,
        paddingHorizontal: mobileSpace.lg,
        paddingTop: mobileSpace.xs,
    },
});

export const SessionHomeHeader = ({
    activeProjectId,
    hostDisplayName,
    onAddProject,
    onChooseProject,
    onMoveProject,
    onOpenArchived,
    onOpenConnectionStatus,
    onOpenInbox,
    onOpenMoreProjects,
    onOpenRecent,
    onOpenSearch,
    onOpenSettings,
    onOpenStatus,
    onOpenUsage,
    onRenameComputer,
    projects,
    theme,
}: {
    activeProjectId: string | null;
    hostDisplayName: string;
    /**
     * Present only for a control device; view and reply devices cannot widen their own Project grant.
     */
    onAddProject?: () => void;
    onChooseProject: (projectId: string | null) => void;
    /**
     * Present only for a control device: a held Project chip can be dragged to a new place.
     */
    onMoveProject?: (projectId: string, toIndex: number) => void;
    onOpenArchived: () => void;
    /**
     * Opens the live Relay and link diagnostics screen for every device role.
     */
    onOpenConnectionStatus: () => void;
    /**
     * Present only for a control device: the Bot Inbox spans every Project, beyond a narrower device grant. Its entry
     * appears under the filters only while Caxri Bot has raised something.
     */
    onOpenInbox?: () => void;
    /**
     * Present when the Project strip leaves Projects out; its More chip opens every Project.
     */
    onOpenMoreProjects?: () => void;
    onOpenRecent: () => void;
    onOpenSearch: () => void;
    onOpenSettings: () => void;
    /**
     * Present only for a control device: computer status names Sessions from every Project.
     */
    onOpenStatus?: () => void;
    /**
     * Opens the Agent usage screen: plan limits, output speed, and API status.
     */
    onOpenUsage: () => void;
    /**
     * Present only for a control device: renames this computer for every paired phone.
     */
    onRenameComputer?: () => void;
    /**
     * The Project chips the strip shows (`visibleProjectChips`).
     */
    projects: Project[];
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const menuAnchor = useRef<HostInstance>(null);
    const menu = usePopoverAnchor(menuAnchor);
    const { close: closeMenu } = menu;
    return (
        <>
            {/* The brand row names the paired computer, so the Project filters below get the full width. */}
            <View style={styles.header}>
                <Image
                    accessibilityIgnoresInvertColors
                    accessible={false}
                    importantForAccessibility="no"
                    source={caxriLogo}
                    style={styles.logo}
                />
                <Text
                    accessibilityLabel={t('sessions.home.pairedComputer', {
                        host: hostDisplayName,
                    })}
                    accessibilityRole="header"
                    numberOfLines={1}
                    style={[styles.hostName, { color: theme.text }]}
                    testID="session-home-host-name"
                >
                    {hostDisplayName}
                </Text>
                <IconButton
                    accessibilityHint={t('sessions.recentChatted.openHint')}
                    accessibilityLabel={t('sessions.recentChatted.title')}
                    icon={History}
                    onPress={onOpenRecent}
                    testID="session-recent-button"
                    theme={theme}
                    variant="toolbar"
                />
                <IconButton
                    accessibilityHint={t('sessions.search.openHint')}
                    accessibilityLabel={t('sessions.search.open')}
                    icon={Search}
                    onPress={onOpenSearch}
                    testID="session-search-button"
                    theme={theme}
                    variant="toolbar"
                />
                <View collapsable={false} ref={menuAnchor}>
                    <IconButton
                        accessibilityHint={t('sessions.home.computerMenuHint')}
                        accessibilityLabel={t('sessions.home.computerMenu')}
                        expanded={menu.isOpen}
                        icon={EllipsisVertical}
                        onPress={menu.open}
                        testID="computer-menu-button"
                        theme={theme}
                        variant="toolbar"
                    />
                </View>
            </View>
            <View style={styles.filters}>
                <ProjectFilterChips
                    activeProjectId={activeProjectId}
                    onChooseProject={onChooseProject}
                    onMoveProject={onMoveProject}
                    onOpenMore={onOpenMoreProjects}
                    projects={projects}
                    theme={theme}
                />
            </View>
            {onOpenInbox ? <BotInboxHomeEntry onOpen={onOpenInbox} theme={theme} /> : null}
            <PopoverMenu
                closeLabel={t('sessions.home.closeComputerMenu')}
                onClose={closeMenu}
                placement={menu.placement}
                theme={theme}
            >
                <Text
                    accessibilityLabel={t('sessions.home.pairedComputer', {
                        host: hostDisplayName,
                    })}
                    numberOfLines={1}
                    style={[styles.menuCaption, { color: theme.muted }]}
                    testID="computer-menu-name"
                >
                    {hostDisplayName}
                </Text>
                {onRenameComputer ? (
                    <PopoverAction
                        icon={Pencil}
                        label={t('settings.rename.title')}
                        onPress={() => {
                            closeMenu();
                            onRenameComputer();
                        }}
                        testID="rename-computer-action"
                        theme={theme}
                    />
                ) : null}
                <PopoverDivider theme={theme} />
                <PopoverAction
                    accessibilityHint={t('usage.openHint')}
                    icon={Gauge}
                    label={t('usage.open')}
                    onPress={() => {
                        closeMenu();
                        onOpenUsage();
                    }}
                    testID="agent-usage-action"
                    theme={theme}
                />
                {onOpenStatus ? (
                    <PopoverAction
                        icon={Activity}
                        label={t('sessions.home.computerStatus')}
                        onPress={() => {
                            closeMenu();
                            onOpenStatus();
                        }}
                        testID="computer-status-action"
                        theme={theme}
                    />
                ) : null}
                <PopoverAction
                    icon={Radio}
                    label={t('sessions.home.connectionStatus')}
                    onPress={() => {
                        closeMenu();
                        onOpenConnectionStatus();
                    }}
                    testID="connection-status-action"
                    theme={theme}
                />
                <PopoverDivider theme={theme} />
                <PopoverAction
                    icon={Archive}
                    label={t('sessions.home.archivedSessions')}
                    onPress={() => {
                        closeMenu();
                        onOpenArchived();
                    }}
                    testID="archived-sessions-action"
                    theme={theme}
                />
                {onAddProject ? (
                    <PopoverAction
                        icon={FolderPlus}
                        label={t('sessions.home.addProject')}
                        onPress={() => {
                            closeMenu();
                            onAddProject();
                        }}
                        testID="add-project-action"
                        theme={theme}
                    />
                ) : null}
                <PopoverDivider theme={theme} />
                <PopoverAction
                    icon={Settings}
                    label={t('sessions.home.settings')}
                    onPress={() => {
                        closeMenu();
                        onOpenSettings();
                    }}
                    testID="settings-action"
                    theme={theme}
                />
            </PopoverMenu>
        </>
    );
};
