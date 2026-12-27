import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { AgentGlyph } from '../../components/agent-icon';
import { Spinner } from '../../components/spinner';
import { useTranslation } from '../../i18n';
import { mobileSpace } from '../../theme/scale';
import type { MobileTheme } from '../../theme/tokens';
import { mobileAgentDisplayName } from '../sessions/agent-display-name';
import type { AgentChatMentionRow } from './agent-chat-mentions';
import { agentChatMentionHeading } from './agent-chat-mentions';
import { agentChatMenuStyles as styles } from './agent-chat-menu-styles';

/**
 * The Agent glyph before a Session's title, so the row reads which Agent's conversation it would cite.
 */
const SESSION_AGENT_GLYPH_SIZE = 16;

const mentionStyles = StyleSheet.create({
    detailIndented: { paddingLeft: SESSION_AGENT_GLYPH_SIZE + mobileSpace.sm },
    line: { alignItems: 'center', flexDirection: 'row', gap: mobileSpace.sm },
    listGap: { marginBottom: 2 },
    name: { flexShrink: 1 },
    rowDimmed: { opacity: 0.45 },
});

const rowLabel = (row: AgentChatMentionRow) =>
    row.kind === 'file'
        ? { detail: row.directory, name: row.name }
        : { detail: row.projectTitle, name: row.title };

/**
 * The `@` list above the Chat input, as Desktop's: Files, then Sessions, each row a name with its folder or Project
 * under it. A Session row shows a spinner while its reference file is prepared. With nothing found it says so instead
 * of vanishing, so a typo reads as a miss; a failed file search says the search is unavailable.
 */
export const AgentChatMentionList = ({
    isEnabled,
    isFilesError,
    isSearching,
    isSessionsError,
    onChoose,
    preparingSessionId,
    rows,
    theme,
}: {
    isEnabled: boolean;
    isFilesError: boolean;
    isSearching: boolean;
    isSessionsError: boolean;
    onChoose: (row: AgentChatMentionRow) => void;
    preparingSessionId: string | undefined;
    rows: readonly AgentChatMentionRow[] | undefined;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    if (rows === undefined) return null;
    const errorNotes: string[] = [];
    if (isFilesError) errorNotes.push(t('chat.mentions.searchFailed'));
    if (isSessionsError) errorNotes.push(t('chat.mentions.sessionsFailed'));
    const note =
        errorNotes.length > 0
            ? errorNotes.join(' ')
            : !isSearching && rows.length === 0
              ? t('chat.mentions.noMatch')
              : undefined;
    return (
        <View
            accessibilityLabel={t('chat.mentions.label')}
            style={[
                styles.list,
                mentionStyles.listGap,
                { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
            testID="agent-chat-mention-list"
        >
            <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled>
                {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list -- Capped at 8 files and 20 Sessions. */}
                {rows.map((row, index) => {
                    const heading = agentChatMentionHeading(rows, index);
                    const { detail, name } = rowLabel(row);
                    const isPreparing =
                        row.kind === 'session' && row.sessionId === preparingSessionId;
                    return (
                        <View
                            key={
                                row.kind === 'file'
                                    ? `file:${row.path}`
                                    : `session:${row.sessionId}`
                            }
                        >
                            {heading ? (
                                <Text
                                    accessibilityRole="header"
                                    style={[
                                        styles.heading,
                                        { color: theme.muted },
                                        index > 0 && {
                                            borderColor: theme.border,
                                            borderTopWidth: StyleSheet.hairlineWidth,
                                        },
                                    ]}
                                >
                                    {t(
                                        heading === 'file'
                                            ? 'chat.mentions.files'
                                            : 'chat.mentions.sessions',
                                    )}
                                </Text>
                            ) : null}
                            <Pressable
                                accessibilityHint={t(
                                    row.kind === 'file'
                                        ? 'chat.mentions.fileHint'
                                        : 'chat.mentions.sessionHint',
                                )}
                                accessibilityLabel={[
                                    name,
                                    row.kind === 'session' && row.agentKind
                                        ? mobileAgentDisplayName(row.agentKind)
                                        : undefined,
                                    detail,
                                ]
                                    .filter(Boolean)
                                    .join(', ')}
                                accessibilityRole="button"
                                accessibilityState={{
                                    busy: isPreparing,
                                    disabled: !isEnabled || preparingSessionId !== undefined,
                                }}
                                disabled={!isEnabled || preparingSessionId !== undefined}
                                onPress={() => onChoose(row)}
                                style={({ pressed }) => [
                                    styles.row,
                                    heading === undefined && {
                                        borderColor: theme.border,
                                        borderTopWidth: StyleSheet.hairlineWidth,
                                    },
                                    preparingSessionId !== undefined &&
                                        !isPreparing &&
                                        mentionStyles.rowDimmed,
                                    pressed && { backgroundColor: theme.elevated },
                                ]}
                                testID={`agent-chat-mention-${index}`}
                            >
                                <View style={mentionStyles.line}>
                                    {row.kind === 'session' ? (
                                        <AgentGlyph
                                            kind={row.agentKind}
                                            size={SESSION_AGENT_GLYPH_SIZE}
                                            theme={theme}
                                        />
                                    ) : null}
                                    <Text
                                        numberOfLines={1}
                                        style={[
                                            styles.name,
                                            mentionStyles.name,
                                            { color: theme.text },
                                        ]}
                                    >
                                        {name}
                                    </Text>
                                    {isPreparing ? <Spinner color={theme.muted} /> : null}
                                </View>
                                {detail ? (
                                    <Text
                                        numberOfLines={1}
                                        style={[
                                            styles.detail,
                                            row.kind === 'session' && mentionStyles.detailIndented,
                                            { color: theme.muted },
                                        ]}
                                    >
                                        {detail}
                                    </Text>
                                ) : null}
                            </Pressable>
                        </View>
                    );
                })}
                {isSearching && rows.length === 0 ? (
                    <View style={styles.notice}>
                        <Spinner color={theme.muted} />
                    </View>
                ) : null}
                {note ? (
                    <View style={styles.notice}>
                        <Text
                            accessibilityLiveRegion="polite"
                            style={[styles.noticeText, { color: theme.muted }]}
                            testID="agent-chat-mention-note"
                        >
                            {note}
                        </Text>
                    </View>
                ) : null}
            </ScrollView>
        </View>
    );
};
