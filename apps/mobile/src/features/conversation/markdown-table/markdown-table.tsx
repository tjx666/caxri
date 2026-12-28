import type { ReactNode } from 'react';
import { createContext, use, useEffect, useRef, useState } from 'react';
import type { ScrollViewInstance, ViewStyle } from 'react-native';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ChevronRight } from 'lucide-react-native';

import { useTranslation } from '../../../i18n';
import type { MobileTheme } from '../../../theme/tokens';
import { ConversationMessageLongPress } from '../conversation-message-actions';
import { MARKDOWN_TABLE_CELL_GAP } from './markdown-table-columns';

/**
 * The column widths of the table a cell renders inside (`markdownTableColumnWidths`). The table rule computes them once
 * from its whole syntax tree; a cell only knows its own column.
 */
const MarkdownTableColumns = createContext<number[]>([]);

const TABLE_STYLE: ViewStyle = { marginBottom: 8, marginTop: 4 };

const TABLE_CELL_STYLE: ViewStyle = { paddingRight: MARKDOWN_TABLE_CELL_GAP, paddingVertical: 6 };
const TABLE_LAST_CELL_STYLE: ViewStyle = { paddingVertical: 6 };

const styles = StyleSheet.create({
    overflowCue: {
        alignItems: 'center',
        borderRadius: 10,
        borderWidth: StyleSheet.hairlineWidth,
        bottom: 0,
        height: 20,
        justifyContent: 'center',
        opacity: 0.9,
        position: 'absolute',
        right: 2,
        top: 6,
        width: 20,
    },
    wrapper: { position: 'relative' },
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
 * scrollbar stays visible on Android, flashes once on iOS, and shows a subtle trailing chevron while more columns lie
 * off-screen to the right.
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
    const hasMoreRight =
        contentWidth > containerWidth + 2 && scrollX < contentWidth - containerWidth - 2;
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
                style={TABLE_STYLE}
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
            {hasMoreRight ? (
                <View
                    pointerEvents="none"
                    style={[
                        styles.overflowCue,
                        { backgroundColor: theme.surface, borderColor: theme.border },
                    ]}
                >
                    <ChevronRight color={theme.muted} size={14} />
                </View>
            ) : null}
        </View>
    );
};
