import type { AgentChatItem } from '../agent-chat-contract.js';

type Notice = Extract<AgentChatItem, { type: 'notice' }>;

/**
 * Two or more spaces separate the columns of Claude Code's terminal table; a single space stays inside a cell (`7d
 * tokens`, `31 days`).
 */
const COLUMN_GAP = /\s{2,}/u;

/**
 * A cell that reads as a quantity (`~90`, `9.3m`, `624×`, or `-` for none), so its column aligns right like the
 * Terminal's.
 */
const QUANTITY = /^(?:-|~?\d[\d.,]*\s?[kmb×x%]?)$/iu;

/**
 * `name = meaning` in the table's legend.
 */
const LEGEND = /^(\S[^=]*?)\s=\s(.+)$/u;

const MARKDOWN_SPECIAL = /[\\`*_[\]<>|~#]/gu;

function escapeMarkdown(text: string): string {
    return text.replaceAll(MARKDOWN_SPECIAL, (character) => `\\${character}`);
}

/**
 * Splits the report into blank-line separated blocks, keeping each line's indentation so an indented block (a table or
 * a legend) is told apart from a prose line.
 */
function blocks(text: string): string[][] {
    const result: string[][] = [];
    let current: string[] = [];
    for (const line of text.split('\n')) {
        if (line.trim()) {
            current.push(line.trimEnd());
            continue;
        }
        if (current.length > 0) result.push(current);
        current = [];
    }
    if (current.length > 0) result.push(current);
    return result;
}

function cells(line: string): string[] {
    return line.trim().split(COLUMN_GAP);
}

function isIndented(lines: string[]): boolean {
    return lines.every((line) => /^\s/u.test(line));
}

/**
 * Rows whose every line splits into the same number (at least two) of space-separated columns.
 */
function columnRows(lines: string[]): string[][] | undefined {
    if (!isIndented(lines)) return undefined;
    const rows = lines.map(cells);
    const width = rows[0]?.length ?? 0;
    if (width < 2 || rows.some((row) => row.length !== width)) return undefined;
    return rows;
}

function tableMarkdown(header: string[], rows: string[][]): string {
    const align = header.map((_, column) =>
        rows.every((row) => QUANTITY.test(row[column] ?? '')) ? '---:' : '---',
    );
    const line = (row: string[]) => `| ${row.map(escapeMarkdown).join(' | ')} |`;
    return [line(header), `| ${align.join(' | ')} |`, ...rows.map(line)].join('\n');
}

/**
 * The legend's lines as a list; a parenthesized line continues the entry above it.
 */
function legendMarkdown(lines: string[]): string {
    const entries: string[] = [];
    for (const raw of lines) {
        const line = raw.trim();
        const match = line.startsWith('(') ? undefined : LEGEND.exec(line);
        if (match?.[1] && match[2]) {
            entries.push(`- **${escapeMarkdown(match[1])}**: ${escapeMarkdown(match[2])}`);
        } else if (entries.length > 0) {
            entries[entries.length - 1] += ` ${escapeMarkdown(line)}`;
        } else {
            entries.push(`- ${escapeMarkdown(line)}`);
        }
    }
    return entries.join('\n');
}

/**
 * Reads Claude Code's `/skill-doctor` report, a terminal table padded with spaces, as Markdown: its title and section
 * names in bold, the skills table as a real table with quantity columns aligned right, the legend as a list, a
 * section's headerless rows (`skill-creator last used 30 days ago`) as list entries, and its remarks as paragraphs.
 *
 * The report has no machine-readable form, so this follows its printed layout. It returns `undefined` when the output
 * has no table with a header, such as a future format or an error, and the caller shows the verbatim text instead.
 */
function skillDoctorReportMarkdown(output: string): string | undefined {
    const parts: string[] = [];
    let hasTable = false;
    const parsed = blocks(output);
    for (const [index, lines] of parsed.entries()) {
        const rows = columnRows(lines);
        const next = parsed.at(index + 1);
        if (rows && !hasTable && rows.length >= 2) {
            const [header = [], ...body] = rows;
            parts.push(tableMarkdown(header, body));
            hasTable = true;
        } else if (rows) {
            parts.push(
                rows
                    .map(
                        ([name = '', ...rest]) =>
                            `- **${escapeMarkdown(name)}** · ${rest.map(escapeMarkdown).join(' · ')}`,
                    )
                    .join('\n'),
            );
        } else if (isIndented(lines) && lines.some((line) => LEGEND.test(line.trim()))) {
            parts.push(legendMarkdown(lines));
        } else if (next && lines.length === 1 && lines[0] && columnRows(next)) {
            // A lone line right above a table or its rows names that section (`Skills loaded this session`).
            parts.push(`**${escapeMarkdown(lines[0].trim())}**`);
        } else {
            parts.push(lines.map((line) => escapeMarkdown(line.trim())).join(' '));
        }
    }
    return hasTable ? parts.join('\n\n') : undefined;
}

/**
 * The Markdown a command's output notice renders in place of its verbatim text, for a command whose report Caxri lays
 * out itself; `undefined` keeps the verbatim text.
 */
export function agentChatCommandReportMarkdown(item: Notice): string | undefined {
    if (item.kind !== 'output' || item.heading?.kind !== 'command' || item.heading.plugin)
        return undefined;
    if (item.heading.command === 'skill-doctor' && item.message)
        return skillDoctorReportMarkdown(item.message);
    return undefined;
}
