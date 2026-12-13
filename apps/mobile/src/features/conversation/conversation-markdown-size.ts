/**
 * A reply's body size and paragraph spacing (the Markdown library's own paragraph margin). Shared so a host that folds
 * the Markdown to whole lines, such as the question card, measures with the same numbers `ConversationMarkdown` draws.
 */
export const CONVERSATION_MARKDOWN = {
    body: { fontSize: 15, lineHeight: 23 },
    paragraph: { marginBottom: 10, marginTop: 10 },
} as const;

/**
 * The secondary size of a transcript record, matching the 13px text around it.
 */
export const CONVERSATION_MARKDOWN_COMPACT = {
    body: { fontSize: 13, lineHeight: 18 },
    paragraph: { marginBottom: 4, marginTop: 4 },
} as const;

/**
 * The room a table cell leaves after its text, before the next column starts.
 */
export const MARKDOWN_TABLE_CELL_GAP = 16;

/**
 * The widest a column grows before its cells wrap, so one long cell cannot push the rest of the table off screen.
 */
const MARKDOWN_TABLE_COLUMN_MAX = 240;

/**
 * Average advance of a Latin character as a share of the font size, rounded up from the system UI font's so a column
 * errs wide rather than breaking its widest cell. A wide (CJK, Hangul, full-width) character takes the full size.
 */
const LATIN_ADVANCE = 0.6;
const WIDE_CHARACTER =
    /[\u{1100}-\u{115F}\u{2E80}-\u{A4CF}\u{AC00}-\u{D7A3}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FF60}\u{FFE0}-\u{FFE6}]/u;

/**
 * The part of the Markdown library's syntax tree node this reads, so the module stays free of the renderer.
 */
interface MarkdownTableNode {
    children: MarkdownTableNode[];
    content: string;
    type: string;
}

function nodeText(node: MarkdownTableNode): string {
    if (node.type === 'text' || node.type === 'code_inline') return node.content;
    return node.children.map(nodeText).join('');
}

function textWidth(text: string, fontSize: number): number {
    let advance = 0;
    for (const character of text) advance += WIDE_CHARACTER.test(character) ? 1 : LATIN_ADVANCE;
    return Math.ceil(advance * fontSize);
}

/**
 * Each column's width in a reply's table (`table` > `thead`/`tbody` > `tr` > `th`/`td`): its widest cell's estimated
 * text width plus the gap, capped. The library gives every cell an equal share of the screen, which broke short words
 * such as `userSettings` mid-word in a narrow column while a wide one sat half empty; sizing columns to their content,
 * as a browser lays out Desktop's table, keeps each word whole and lets a table wider than the screen scroll sideways.
 *
 * React Native cannot size a column to its cells across rows, so the width is estimated from the characters rather than
 * measured.
 */
export function markdownTableColumnWidths(table: MarkdownTableNode, fontSize: number): number[] {
    const widths: number[] = [];
    for (const section of table.children) {
        for (const row of section.children) {
            for (const [column, cell] of row.children.entries()) {
                const width = Math.min(
                    textWidth(nodeText(cell), fontSize) + MARKDOWN_TABLE_CELL_GAP,
                    MARKDOWN_TABLE_COLUMN_MAX,
                );
                widths[column] = Math.max(widths[column] ?? 0, width);
            }
        }
    }
    return widths;
}
