import { StyleSheet, View } from 'react-native';

import type { RenderRules } from '@ronradtke/react-native-markdown-display';

import type { MobileTheme } from '../../../theme/tokens';
import { MarkdownTable, MarkdownTableCell } from './markdown-table';
import { markdownTableColumnWidths } from './markdown-table-columns';

/**
 * The render rules of a reply's table. A table sizes each column to its content and scrolls sideways when wider than
 * the screen, with only a hairline under each row as on Desktop. The library's own table boxed every cell in an equal
 * share of the width, which broke short words mid-word (`userSe` over `ttings`). The header's semibold comes from the
 * Markdown style's `th`, which its text inherits.
 */
export function markdownTableRules(
    theme: MobileTheme,
    fontSize: number,
): Pick<RenderRules, 'table' | 'td' | 'th' | 'tr'> {
    return {
        table: (node, children) => (
            <MarkdownTable
                key={node.key}
                theme={theme}
                widths={markdownTableColumnWidths(node, fontSize)}
            >
                {children}
            </MarkdownTable>
        ),
        tr: (node, children, parents) => {
            const section = parents[0];
            const isLast = section.type === 'tbody' && node.index === section.children.length - 1;
            const isHeader = section.type === 'thead';
            return (
                <View
                    key={node.key}
                    style={{
                        borderBottomWidth: isLast ? 0 : isHeader ? 1.5 : StyleSheet.hairlineWidth,
                        borderColor: theme.border,
                        flexDirection: 'row',
                    }}
                >
                    {children}
                </View>
            );
        },
        th: (node, children) => (
            <MarkdownTableCell column={node.index} key={node.key}>
                {children}
            </MarkdownTableCell>
        ),
        td: (node, children) => (
            <MarkdownTableCell column={node.index} key={node.key}>
                {children}
            </MarkdownTableCell>
        ),
    };
}
