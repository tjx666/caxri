/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { AgentAvatar } from '../../../components/agent-icon';
import { BottomSheet, SheetTitle } from '../../../components/bottom-sheet';
import { ScreenState } from '../../../components/screen-state';
import { useTranslation } from '../../../i18n';
import { mobileRadius, mobileSpace, mobileType, PRESSED_OPACITY } from '../../../theme/scale';
import type { MobileTheme } from '../../../theme/tokens';
import { SessionStatusGlyph } from '../components/session-status-glyph';
import type { MobileSessionItem } from '../session-model';
import {
    sessionAgeLabel,
    sessionAgentLabel,
    sessionStateLabel,
    sessionTitleForDisplay,
} from '../session-row-model';
import { resolveRecentChattedView } from './model';
import { useRecentChattedSessions } from './use-recent-chatted-sessions';

const RecentChattedRow = ({
    isSaved,
    now,
    onPress,
    savedAt,
    session,
    theme,
}: {
    isSaved: boolean;
    now: number;
    onPress: () => void;
    savedAt: number | null;
    session: MobileSessionItem;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const title = sessionTitleForDisplay(session.title, t);
    const timestamp = session.lastUserMessageAt ?? session.sessionActivityAt;
    const age = sessionAgeLabel(timestamp, now, t);
    const state = sessionStateLabel(session.stateLabel, isSaved ? savedAt : null, now, t);
    const accessibilityLabel = `${title}, ${session.projectTitle}, ${sessionAgentLabel(session, t)}, ${state}, ${age}`;

    return (
        <Pressable
            accessibilityLabel={accessibilityLabel}
            accessibilityRole="button"
            onPress={onPress}
            style={({ pressed }) => [
                styles.row,
                {
                    backgroundColor: pressed ? theme.elevated : 'transparent',
                    opacity: pressed ? PRESSED_OPACITY : 1,
                },
            ]}
            testID={`recent-chatted-session-${session.id}`}
        >
            <AgentAvatar kind={session.primaryTerminal?.kind} theme={theme} />
            <View style={styles.copy}>
                <Text
                    numberOfLines={1}
                    style={[
                        styles.title,
                        session.hasUnread ? styles.unreadTitle : null,
                        { color: theme.text },
                    ]}
                >
                    {title}
                </Text>
                <View style={styles.metaLine}>
                    <Text numberOfLines={1} style={[styles.meta, { color: theme.muted }]}>
                        {session.projectTitle}
                    </Text>
                    <Text style={[styles.age, { color: theme.muted }]}>{`· ${age}`}</Text>
                </View>
            </View>
            <View style={styles.status}>
                <SessionStatusGlyph
                    isSaved={isSaved}
                    label={state}
                    session={session}
                    theme={theme}
                />
            </View>
        </Pressable>
    );
};

/**
 * Cross-Project "Recently Chatted" bottom sheet opened from the Session home header. Lists up to 20 active Sessions
 * ordered by the Server-synced `lastUserMessageAt` timestamp, independent of the home list's active Project filter.
 */
export const RecentChattedSheet = ({
    cachedEntries,
    now,
    onClose,
    onOpenSession,
    savedAt,
    theme,
}: {
    cachedEntries: readonly MobileSessionItem[];
    now: number;
    onClose: () => void;
    onOpenSession: (sessionId: string) => void;
    savedAt: number | null;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const query = useRecentChattedSessions();
    const view = resolveRecentChattedView({
        cachedEntries,
        fetchStatus: query.fetchStatus,
        isConnected: query.isConnected,
        isError: query.isError,
        now,
        serverSessions: query.data?.sessions,
        t,
    });

    return (
        <BottomSheet
            closeLabel={t('sessions.recentChatted.close')}
            maxHeight="80%"
            onClose={onClose}
            testID="recent-chatted-sheet"
            theme={theme}
        >
            {(dismiss) => (
                <>
                    <View style={styles.header}>
                        <SheetTitle theme={theme} title={t('sessions.recentChatted.title')} />
                        <Text style={[styles.scope, { color: theme.muted }]}>
                            {t('sessions.recentChatted.scope')}
                        </Text>
                    </View>
                    {view.kind === 'loading' ? (
                        <ScreenState
                            kind="loading"
                            testID="recent-chatted-loading"
                            theme={theme}
                            title={t('sessions.recentChatted.loading')}
                        />
                    ) : view.kind === 'offline' ? (
                        <ScreenState
                            actionLabel={t('common.close')}
                            kind="offline"
                            onAction={dismiss}
                            testID="recent-chatted-offline"
                            theme={theme}
                            title={t('sessions.recentChatted.offline')}
                        />
                    ) : view.kind === 'error' ? (
                        <ScreenState
                            actionLabel={t('common.retry')}
                            kind="error"
                            onAction={() => {
                                void query.refetch();
                            }}
                            testID="recent-chatted-error"
                            theme={theme}
                            title={t('sessions.recentChatted.loadFailed')}
                        />
                    ) : view.kind === 'empty' ? (
                        <ScreenState
                            detail={t('sessions.recentChatted.emptyDetail')}
                            kind="empty"
                            testID="recent-chatted-empty"
                            theme={theme}
                            title={t('sessions.recentChatted.emptyTitle')}
                        />
                    ) : (
                        <ScrollView
                            contentContainerStyle={styles.list}
                            testID="recent-chatted-list"
                        >
                            {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list -- Capped at 20 recent Sessions (`MOBILE_RECENT_SESSIONS_MAX`). */}
                            {view.sessions.map((session) => (
                                <RecentChattedRow
                                    isSaved={view.isSaved}
                                    key={session.id}
                                    now={now}
                                    onPress={() => {
                                        onOpenSession(session.id);
                                        dismiss();
                                    }}
                                    savedAt={savedAt}
                                    session={session}
                                    theme={theme}
                                />
                            ))}
                        </ScrollView>
                    )}
                </>
            )}
        </BottomSheet>
    );
};

const styles = StyleSheet.create({
    age: { ...mobileType.meta, flexShrink: 0 },
    copy: { flex: 1, gap: mobileSpace.xxs, minWidth: 0 },
    header: {
        alignItems: 'baseline',
        flexDirection: 'row',
        justifyContent: 'space-between',
        paddingRight: mobileSpace.lg,
    },
    list: { paddingBottom: mobileSpace.sm },
    meta: { ...mobileType.meta, flexShrink: 1 },
    metaLine: { alignItems: 'center', flexDirection: 'row', gap: mobileSpace.xs, minWidth: 0 },
    row: {
        alignItems: 'center',
        borderRadius: mobileRadius.md,
        flexDirection: 'row',
        gap: mobileSpace.md,
        marginHorizontal: mobileSpace.sm,
        minHeight: 60,
        paddingHorizontal: mobileSpace.md,
        paddingVertical: mobileSpace.sm,
    },
    scope: { ...mobileType.meta },
    status: {
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: 20,
    },
    title: { ...mobileType.bodyStrong, fontWeight: '500' },
    unreadTitle: { fontWeight: '700' },
});

/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
