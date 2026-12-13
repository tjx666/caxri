import type { ReactNode } from 'react';
import { createContext, use, useEffect, useRef } from 'react';
import type { ScrollViewInstance, ViewStyle } from 'react-native';
import { ScrollView, View } from 'react-native';

import { MARKDOWN_TABLE_CELL_GAP } from './markdown-table-columns';

/**
 * The column widths of the table a cell renders inside (`markdownTableColumnWidths`). The table rule computes them once
 * from its whole syntax tree; a cell only knows its own column.
 */
const MarkdownTableColumns = createContext<number[]>([]);

const TABLE_STYLE: ViewStyle = { marginVertical: 4 };

const TABLE_CELL_STYLE: ViewStyle = { paddingRight: MARKDOWN_TABLE_CELL_GAP, paddingVertical: 6 };

export const MarkdownTableCell = ({
    children,
    column,
}: {
    children: ReactNode;
    column: number;
}) => {
    const widths = use(MarkdownTableColumns);
    return <View style={[TABLE_CELL_STYLE, { width: widths[column] }]}>{children}</View>;
};

/**
 * A reply's table, scrolled sideways when its columns outgrow the screen. A phone fits about three columns, so the
 * scrollbar stays visible on Android and flashes once on iOS: with the columns past the edge hidden, nothing else tells
 * the reader there is more of the table to the right.
 */
export const MarkdownTable = ({ children, widths }: { children: ReactNode; widths: number[] }) => {
    const scroll = useRef<ScrollViewInstance>(null);
    useEffect(() => {
        scroll.current?.flashScrollIndicators();
    }, []);
    return (
        <ScrollView
            horizontal
            persistentScrollbar
            ref={scroll}
            showsHorizontalScrollIndicator
            style={TABLE_STYLE}
            testID="conversation-table"
        >
            <MarkdownTableColumns value={widths}>
                <View>{children}</View>
            </MarkdownTableColumns>
        </ScrollView>
    );
};
