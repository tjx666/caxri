import { describe, expect, it, vi } from 'vitest';

import { parseMarkdown } from '../../conversation-markdown-parser';
import { MARKDOWN_TABLE_CELL_GAP, markdownTableColumnWidths } from '../markdown-table-columns';

/**
 * The package entry pulls in React Native, which Node cannot load; its parser modules are plain JavaScript.
 */
vi.mock('@ronradtke/react-native-markdown-display', async () => ({
    parser: (await import('@ronradtke/react-native-markdown-display/dist/lib/view/parser.js'))
        .default,
}));

function tableOf(markdown: string) {
    const table = parseMarkdown(markdown).find((node) => node.type === 'table');
    if (!table) throw new Error('no table');
    return table;
}

describe('a reply table on a phone', () => {
    it('sizes each column to its widest cell, so a short word never breaks', () => {
        const [skill, source, uses] = markdownTableColumnWidths(
            tableOf(
                [
                    '| skill | source | uses |',
                    '| --- | --- | ---: |',
                    '| alpha-skill | userSettings | 0× |',
                    '| gamma | projectSettings | 71× |',
                ].join('\n'),
            ),
            13,
        );
        expect(skill).toBe(Math.ceil('alpha-skill'.length * 0.6 * 13) + MARKDOWN_TABLE_CELL_GAP);
        expect(source).toBe(
            Math.ceil('projectSettings'.length * 0.6 * 13) + MARKDOWN_TABLE_CELL_GAP,
        );
        // The header is the widest cell of a short numeric column; the last column drops trailing gap.
        expect(uses).toBe(Math.ceil('uses'.length * 0.6 * 13));
    });

    it('counts a wide character at the full size and caps a long column so it wraps', () => {
        const [name, note] = markdownTableColumnWidths(
            tableOf(
                ['| 名称 | note |', '| --- | --- |', `| a | ${'word '.repeat(40)} |`].join('\n'),
            ),
            15,
        );
        expect(name).toBe(30 + MARKDOWN_TABLE_CELL_GAP);
        expect(note).toBe(240);
    });
});
