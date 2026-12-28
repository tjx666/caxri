import type { ReactNode } from 'react';
import { createContext, use, useEffect, useRef, useState } from 'react';
import type { ScrollViewInstance, ViewStyle } from 'react-native';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { ChevronRight } from 'lucide-react-native';

import { useTranslation } from '../../../i18n';
import { mobileSpace, mobileType } from '../../../theme/scale';
import type { MobileTheme } from '../../../theme/tokens';
import { ConversationMessageLongPress } from '../conversation-message-actions';
import { MARKDOWN_TABLE_CELL_GAP } from './markdown-table-columns';

/**
 * The column widths of the table a cell renders inside (`markdownTableColumnWidths`). The table rule computes them once
 * from its whole syntax tree; a cell only knows its own column.
 */
const MarkdownTableColumns = createContext<number[]>([]);

const TABLE_CELL_STYLE: ViewStyle = { paddingRight: MARKDOWN_TABLE_CELL_GAP, paddingVertical: 6 };
const TABLE_LAST_CELL_STYLE: ViewStyle = { paddingVertical: 6 };

const styles = StyleSheet.create({
    scrollHint: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: mobileSpace.xxs,
        justifyContent: 'flex-end',
        marginTop: mobileSpace.xs,
    },
    wrapper: { marginBottom: 8, marginTop: 4 },
});

export const MarkdownTableCell = ({
    children,
    column,
}: {
    children: ReactNode;
    column: number;
}) => {
    const widths = use(MarkdownTableColumns);
    const isLast = column === widths.length - 1;
    return (
        <View
            style={[isLast ? TABLE_LAST_CELL_STYLE : TABLE_CELL_STYLE, { width: widths[column] }]}
        >
            {children}
        </View>
    );
};

/**
 * A reply's table, scrolled sideways when its columns outgrow the screen. A phone fits about three columns, so the
 * scrollbar stays visible on Android, flashes once on iOS, and a non-overlapping hint row below the table fades out
 * once the user reaches the right edge (keeping the row height reserved so scrolling never jumps).
 *
 * When rendered inside a message with long-press actions (`ConversationMessageLongPress`), the inner `Pressable` claims
 * the touch responder inside the `ScrollView` instead of letting the outer `ConversationMessagePress` claim it: on
 * Android, an ancestor `Pressable` responder blocks normal-speed horizontal drags on a child `ScrollView`, while a
 * descendant `Pressable` lets the `ScrollView` intercept drags at any speed and still forwards long presses to the
 * message actions sheet.
 */
export const MarkdownTable = ({
    children,
    theme,
    widths,
}: {
    children: ReactNode;
    theme: MobileTheme;
    widths: number[];
}) => {
    const { t } = useTranslation();
    const openMessage = use(ConversationMessageLongPress);
    const scroll = useRef<ScrollViewInstance>(null);
    const [containerWidth, setContainerWidth] = useState(0);
    const [contentWidth, setContentWidth] = useState(0);
    const [scrollX, setScrollX] = useState(0);
    const isScrollable = contentWidth > containerWidth + 2;
    const hasMoreRight = isScrollable && scrollX < contentWidth - containerWidth - 2;
    useEffect(() => {
        scroll.current?.flashScrollIndicators();
    }, []);
    const updateScrollX = (x: number): void => {
        setScrollX((current) => (Math.abs(current - x) > 1 ? x : current));
    };
    return (
        <View
            onLayout={(event) => setContainerWidth(event.nativeEvent.layout.width)}
            style={styles.wrapper}
        >
            <ScrollView
                accessibilityHint={t('conversation.tableScrollHint')}
                horizontal
                onContentSizeChange={(width) => setContentWidth(width)}
                onMomentumScrollEnd={(event) => updateScrollX(event.nativeEvent.contentOffset.x)}
                onScrollEndDrag={(event) => updateScrollX(event.nativeEvent.contentOffset.x)}
                persistentScrollbar
                ref={scroll}
                showsHorizontalScrollIndicator
                testID="conversation-table"
            >
                <MarkdownTableColumns value={widths}>
                    {openMessage ? (
                        <Pressable onLongPress={openMessage}>{children}</Pressable>
                    ) : (
                        <View>{children}</View>
                    )}
                </MarkdownTableColumns>
            </ScrollView>
            {isScrollable ? (
                <View
                    accessibilityElementsHidden={!hasMoreRight}
                    importantForAccessibility={hasMoreRight ? 'auto' : 'no-hide-descendants'}
                    pointerEvents="none"
                    style={[styles.scrollHint, { opacity: hasMoreRight ? 1 : 0 }]}
                >
                    <Text style={[mobileType.caption, { color: theme.muted }]}>
                        {t('conversation.tableScrollHint')}
                    </Text>
                    <ChevronRight color={theme.muted} size={12} />
                </View>
            ) : null}
        </View>
    );
};
