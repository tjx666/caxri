/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ListRenderItemInfo } from 'react-native';
import {
    FlatList,
    Pressable,
    StyleSheet,
    Text,
    TextInput,
    useWindowDimensions,
    View,
} from 'react-native';

import type { UserMessageSearchSnippet } from '@caxri/protocol';
import { snippetSegments } from '@caxri/protocol';
import { Search, X } from 'lucide-react-native';

import { BottomSheet, SheetTitle } from '../../../components/bottom-sheet';
import { IconButton } from '../../../components/icon-button';
import { useTranslation } from '../../../i18n';
import { mobileControl, mobileRadius, mobileSpace, mobileType } from '../../../theme/scale';
import type { MobileTheme } from '../../../theme/tokens';
import type { ConversationMessageMark } from './conversation-message-index';
import { conversationMessageSearchMarks } from './conversation-message-index';

/**
 * Every row is two clamped lines tall, so the list opens scrolled to the current message without measuring rows. Text
 * grows with the system font size, so the row height does too, or a large font would clip the second line.
 */
const rowHeight = (fontScale: number): number =>
    Math.ceil(mobileType.body.lineHeight * fontScale) * 2 + mobileSpace.sm * 2;

/**
 * Rows kept above the current one when the sheet opens, so the messages just before it (the usual target) are in view.
 */
const ROWS_ABOVE_CURRENT = 2;

interface SheetRowItem {
    mark: ConversationMessageMark;
    snippet?: UserMessageSearchSnippet;
}

const rowKey = (item: SheetRowItem): string => item.mark.id;

/**
 * The phone's form of Desktop's message rail list: every user message the phone holds, oldest first, the one being read
 * marked, with client-side search across all loaded message bodies. Tapping a row jumps there and closes the sheet.
 * `header` is the Conversation's own load-earlier row, held above the rows so a message from before the loaded pages is
 * one tap away wherever the list is scrolled.
 */
export const ConversationMessageIndexSheet = ({
    activeIndex,
    header,
    marks,
    onClose,
    onSelect,
    theme,
}: {
    /**
     * The position in `marks` of the message being read, or `-1`.
     */
    activeIndex: number;
    header: ReactNode;
    marks: readonly ConversationMessageMark[];
    onClose: () => void;
    onSelect: (mark: ConversationMessageMark) => void;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const height = rowHeight(useWindowDimensions().fontScale);
    const listReference = useRef<FlatList<SheetRowItem>>(null);
    const [query, setQuery] = useState('');
    const trimmedQuery = query.trim();
    const isSearching = trimmedQuery !== '';
    const fallbackLabel = t('conversation.messages.attachmentsOnly');
    const activeId = activeIndex >= 0 ? marks[activeIndex]?.id : undefined;

    const searchMatches = useMemo(
        () =>
            isSearching
                ? conversationMessageSearchMarks(marks, trimmedQuery, fallbackLabel)
                : undefined,
        [fallbackLabel, isSearching, marks, trimmedQuery],
    );
    const rows = useMemo<readonly SheetRowItem[]>(
        () => searchMatches ?? marks.map((mark) => ({ mark })),
        [marks, searchMatches],
    );

    const previousQuery = useRef('');
    useEffect(() => {
        if (previousQuery.current === trimmedQuery) return;
        previousQuery.current = trimmedQuery;
        const targetOffset =
            trimmedQuery === '' ? Math.max(activeIndex - ROWS_ABOVE_CURRENT, 0) * height : 0;
        listReference.current?.scrollToOffset({ animated: false, offset: targetOffset });
    }, [activeIndex, height, trimmedQuery]);

    const rowLayout = useCallback(
        (_: ArrayLike<SheetRowItem> | null | undefined, index: number) => ({
            index,
            length: height,
            offset: height * index,
        }),
        [height],
    );
    const renderRow = useCallback(
        (dismiss: () => void) =>
            ({ index, item }: ListRenderItemInfo<SheetRowItem>) => {
                const { mark, snippet } = item;
                const isActive = mark.id === activeId;
                const label = snippet?.text ?? (mark.preview || fallbackLabel);
                const segments =
                    snippet && snippet.highlights.length > 0 ? snippetSegments(snippet) : null;
                return (
                    <Pressable
                        accessibilityLabel={t('conversation.messages.goTo', { preview: label })}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isActive }}
                        onPress={() => {
                            onSelect(mark);
                            dismiss();
                        }}
                        style={({ pressed }) => [
                            styles.row,
                            {
                                height,
                                backgroundColor: isActive
                                    ? theme.selection
                                    : pressed
                                      ? theme.elevated
                                      : 'transparent',
                                borderLeftColor: isActive ? theme.primary : 'transparent',
                            },
                        ]}
                        testID={`conversation-messages-row-${index}`}
                    >
                        <Text
                            numberOfLines={2}
                            style={[
                                isActive ? mobileType.bodyStrong : mobileType.body,
                                { color: snippet || mark.preview ? theme.text : theme.muted },
                            ]}
                        >
                            {segments
                                ? segments.map((segment, segmentIndex) => {
                                      if (!segment.isMatch) return segment.text;
                                      const start = segments
                                          .slice(0, segmentIndex)
                                          .reduce(
                                              (length, previous) => length + previous.text.length,
                                              0,
                                          );
                                      return (
                                          <Text
                                              key={start}
                                              style={[styles.match, { color: theme.primary }]}
                                          >
                                              {segment.text}
                                          </Text>
                                      );
                                  })
                                : label}
                        </Text>
                    </Pressable>
                );
            },
        [activeId, fallbackLabel, height, onSelect, t, theme],
    );
    const detail = searchMatches
        ? t('conversation.messages.matchCount', {
              matched: searchMatches.length,
              total: marks.length,
          })
        : t(
              marks.length === 1
                  ? 'conversation.messages.countOne'
                  : 'conversation.messages.countOther',
              { count: marks.length },
          );
    return (
        <BottomSheet
            closeLabel={t('conversation.messages.close')}
            maxHeight="75%"
            onClose={onClose}
            testID="conversation-messages-sheet"
            theme={theme}
        >
            {(dismiss) => (
                <View style={styles.content}>
                    <SheetTitle
                        detail={detail}
                        theme={theme}
                        title={t('conversation.messages.title')}
                    />
                    <View
                        style={[
                            styles.searchField,
                            { backgroundColor: theme.elevated, borderColor: theme.border },
                        ]}
                    >
                        <Search color={theme.muted} size={18} />
                        <TextInput
                            accessibilityLabel={t('conversation.messages.searchLabel')}
                            autoCapitalize="none"
                            autoCorrect={false}
                            onChangeText={setQuery}
                            placeholder={t('conversation.messages.searchPlaceholder')}
                            placeholderTextColor={theme.muted}
                            returnKeyType="search"
                            style={[styles.searchInput, { color: theme.text }]}
                            testID="conversation-messages-search-input"
                            value={query}
                        />
                        {query ? (
                            <IconButton
                                accessibilityLabel={t('conversation.messages.clearSearch')}
                                icon={X}
                                onPress={() => setQuery('')}
                                size={18}
                                testID="conversation-messages-search-clear"
                                theme={theme}
                            />
                        ) : null}
                    </View>
                    <View style={styles.header}>{header}</View>
                    <FlatList
                        data={rows}
                        getItemLayout={rowLayout}
                        initialScrollIndex={Math.max(activeIndex - ROWS_ABOVE_CURRENT, 0)}
                        keyboardDismissMode="on-drag"
                        keyboardShouldPersistTaps="handled"
                        keyExtractor={rowKey}
                        ListEmptyComponent={
                            isSearching ? (
                                <View style={styles.empty} testID="conversation-messages-empty">
                                    <Text style={[mobileType.meta, { color: theme.muted }]}>
                                        {t('conversation.messages.noMatches')}
                                    </Text>
                                </View>
                            ) : undefined
                        }
                        ref={listReference}
                        renderItem={renderRow(dismiss)}
                        style={styles.list}
                    />
                </View>
            )}
        </BottomSheet>
    );
};

/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */

const styles = StyleSheet.create({
    /**
     * Flexes inside the sheet's height cap so a long list scrolls instead of overflowing.
     */
    content: { flexShrink: 1 },
    searchField: {
        alignItems: 'center',
        borderRadius: mobileRadius.md,
        borderWidth: StyleSheet.hairlineWidth,
        flexDirection: 'row',
        gap: mobileSpace.sm,
        marginBottom: mobileSpace.sm,
        marginHorizontal: mobileSpace.xs,
        minHeight: mobileControl.row,
        paddingLeft: mobileSpace.md,
    },
    searchInput: { ...mobileType.body, flex: 1, paddingVertical: mobileSpace.sm },
    list: { flexShrink: 1 },
    header: { paddingBottom: mobileSpace.xs },
    empty: {
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: mobileSpace.md,
        paddingVertical: mobileSpace.xl,
    },
    match: { fontWeight: '600' },
    row: {
        borderLeftWidth: 3,
        borderRadius: mobileRadius.sm,
        justifyContent: 'center',
        paddingHorizontal: mobileSpace.md,
        paddingVertical: mobileSpace.sm,
    },
});
