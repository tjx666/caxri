/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { LOADING_REVEAL_DELAY_MS } from '../../../components/loading-delay';
import { Spinner } from '../../../components/spinner';
import type { TranslationKey } from '../../../i18n';
import { useTranslation } from '../../../i18n';
import { mobileSpace, mobileType } from '../../../theme/scale';
import type { MobileTheme } from '../../../theme/tokens';
import type { AgentChatClippedNoticeState } from './message-hydration-model';

function noticeLabelKey(notice: AgentChatClippedNoticeState): TranslationKey {
    if (notice.kind === 'loading') return 'chat.message.loadingFull';
    if (notice.kind === 'offline') return 'chat.message.clippedOffline';
    if (notice.reason === 'tooLong') return 'chat.message.clippedTooLong';
    if (notice.reason === 'unavailable') return 'chat.message.clippedUnavailable';
    return 'chat.message.clippedFailed';
}

/**
 * Compact status line above a message whose head was clipped for the mobile frame: quiet loading feedback on slow links
 * (revealed only after `LOADING_REVEAL_DELAY_MS` so fast local reads never flash), an offline explanation when
 * disconnected, or a retry action when the read failed.
 */
export const ClippedMessageNotice = ({
    align = 'left',
    id,
    notice,
    onRetry,
    theme,
}: {
    align?: 'left' | 'right';
    id: string;
    notice: AgentChatClippedNoticeState;
    onRetry: () => void;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const isLoading = notice.kind === 'loading';
    const [revealedFor, setRevealedFor] = useState<string | null>(null);
    useEffect(() => {
        if (!isLoading) return;
        const timer = setTimeout(() => setRevealedFor(id), LOADING_REVEAL_DELAY_MS);
        return () => clearTimeout(timer);
    }, [id, isLoading]);

    if (isLoading && revealedFor !== id) return null;

    return (
        <View
            style={[styles.row, align === 'right' && styles.rowRight]}
            testID={`agent-chat-clipped-notice-${id}`}
        >
            {isLoading ? <Spinner color={theme.muted} size={14} /> : null}
            <Text style={[styles.text, { color: theme.muted }]}>{t(noticeLabelKey(notice))}</Text>
            {notice.kind === 'failed' && notice.canRetry ? (
                <Pressable
                    accessibilityRole="button"
                    hitSlop={8}
                    onPress={onRetry}
                    testID={`agent-chat-clipped-retry-${id}`}
                >
                    <Text style={[styles.retry, { color: theme.primary }]}>
                        {t('common.retry')}
                    </Text>
                </Pressable>
            ) : null}
        </View>
    );
};

const styles = StyleSheet.create({
    row: {
        alignItems: 'center',
        alignSelf: 'center',
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: mobileSpace.sm,
        marginBottom: mobileSpace.xs,
        maxWidth: 680,
        width: '100%',
    },
    rowRight: { justifyContent: 'flex-end' },
    text: { ...mobileType.caption, flexShrink: 1 },
    retry: { ...mobileType.caption, fontWeight: '600' },
});
/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
