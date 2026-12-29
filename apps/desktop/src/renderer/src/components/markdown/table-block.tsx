import type { CSSProperties } from 'react';

import type { MarkdownBlock } from '@caxri/markdown';
import { tableToHtml, tableToMarkdown } from '@caxri/markdown';

import { useTranslation } from '../../i18n';
import { writeClipboardContent } from '../../lib/clipboard';
import { cn } from '../../lib/utilities';
import { writeRichToClipboardWithFeedback } from '../copy-feedback';
import { HorizontalScrollArea } from '../scroll-fade';
import { BlockFullscreenButton, BlockFullscreenDialog } from './block-fullscreen-dialog';
import { CopyIconButton } from './copy-icon-button';
import { InlineNodes } from './inline-nodes';
import { useMarkdownContext } from './markdown-context';
import { useBlockFullscreen } from './use-block-fullscreen';

type TableBlockNode = Extract<MarkdownBlock, { type: 'table' }>;

const alignClassName = {
    center: 'text-center',
    left: 'text-left',
    right: 'text-right',
} as const;

/**
 * A GFM table. The transcript variant sets it open, as the Codex app does: no frame or header tint, only row hairlines,
 * with the first column flush to the prose. It is as wide as its content rather than the column, so a two-column table
 * does not stretch its hairlines across the transcript. On transcript surfaces that opt in via `canBreakout`, a wider
 * table expands symmetrically past the centered prose column into the viewport's side gutters up to the edge/rail
 * clearance (Antigravity Desktop) and scrolls sideways with `ScrollFade` edge cues once it still overflows. Its Copy
 * and View Full Screen buttons float over the top-right corner only while the pointer is over the table or focus is
 * inside it, on an elevated pill above the edge fade so they never print over a header cell. Copy puts both Markdown
 * text and an HTML table on the clipboard, so it pastes as a table into a spreadsheet and as Markdown into an editor;
 * full screen lays the table out at the window's width in 13px text.
 */
export function TableBlock({
    block,
    canBreakout = false,
    listDepth = 0,
}: {
    block: TableBlockNode;
    canBreakout?: boolean;
    listDepth?: number;
}) {
    const { t } = useTranslation();
    const { variant } = useMarkdownContext();
    const fullscreen = useBlockFullscreen();
    if (variant !== 'transcript') return <Table block={block} isTranscript={false} />;
    const isBreakout = canBreakout;
    const copy = (
        <CopyIconButton
            copy={() =>
                writeRichToClipboardWithFeedback(writeClipboardContent, {
                    text: tableToMarkdown(block),
                    html: tableToHtml(block),
                })
            }
            label={t('core.copy.table')}
        />
    );
    const frame = (
        <div
            className={cn(
                'group/table relative pt-1',
                isBreakout && 'pointer-events-auto max-w-full min-w-0 flex-initial',
            )}
            data-markdown-table-breakout={isBreakout ? '' : undefined}
        >
            <Table block={block} isTranscript />
            <div className="pointer-events-none absolute -top-3 right-0 z-10 flex items-center gap-0.5 rounded-md border border-border bg-elevated p-0.5 opacity-0 transition-opacity duration-(--motion-feedback) group-focus-within/table:pointer-events-auto group-focus-within/table:opacity-100 group-hover/table:pointer-events-auto group-hover/table:opacity-100">
                {copy}
                <BlockFullscreenButton onOpen={fullscreen.open} />
            </div>
            <BlockFullscreenDialog
                actions={copy}
                bodyClassName="px-4 pt-0 pb-2"
                isOpen={fullscreen.isOpen}
                title={t('core.block.table')}
                onOpenChange={fullscreen.setOpen}
            >
                <Table block={block} isFullscreen isTranscript />
            </BlockFullscreenDialog>
        </div>
    );
    if (!isBreakout) return frame;
    return (
        <div
            className="agent-chat-table-breakout"
            style={
                listDepth > 0
                    ? ({ '--markdown-list-indent': `${listDepth * 1.25}rem` } as CSSProperties)
                    : undefined
            }
        >
            <div aria-hidden="true" className="agent-chat-table-breakout-start" />
            {frame}
            <div aria-hidden="true" className="agent-chat-table-breakout-end" />
        </div>
    );
}

function Table({
    block,
    isFullscreen = false,
    isTranscript,
}: {
    block: TableBlockNode;
    isFullscreen?: boolean;
    isTranscript: boolean;
}) {
    const cellClassName = (column: number) =>
        cn(
            'border-0 border-b border-solid border-border align-top',
            isTranscript ? 'px-3 py-2 first:pl-0 last:pr-0' : 'px-2 py-1',
            alignClassName[block.align[column] ?? 'left'],
        );
    const table =
        (
            /*
             * `wrap-break-word` overrides the `wrap-anywhere` a Chat message sets on its prose. `anywhere` lets the
             * browser count every character as a break point when it sizes table columns, so a narrow column such as
             * a row number shrinks to one character and `11` breaks into `1` over `1`. `break-word` still splits a
             * token that cannot fit, but no longer squeezes columns; a table wider than its container scrolls.
             */
            <table
                className={cn(
                    'border-collapse leading-5 wrap-break-word',
                    isFullscreen ? 'text-[13px]' : 'text-[12px]',
                    isTranscript && '[&_tbody_tr:last-child>td]:border-b-0',
                    isFullscreen && 'min-w-full',
                )}
            >
                <thead>
                    <tr>
                        {block.header.map((cell, column) => (
                            <th
                                className={cn(
                                    cellClassName(column),
                                    'font-semibold text-foreground',
                                    isTranscript && 'whitespace-nowrap',
                                    isFullscreen &&
                                        'sticky top-0 z-[1] bg-elevated shadow-[inset_0_-1px_0_var(--border)]',
                                )}
                                key={column}
                                scope="col"
                            >
                                <InlineNodes nodes={cell} />
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {block.rows.map((row, rowIndex) => (
                        <tr key={rowIndex}>
                            {row.map((cell, column) => (
                                <td className={cellClassName(column)} key={column}>
                                    <InlineNodes nodes={cell} />
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        );
    // In fullscreen, return the table directly so BlockFullscreenDialog's focused body scrolls both axes on open.
    if (isFullscreen) return table;
    return (
        <HorizontalScrollArea fill={isTranscript ? 'background' : 'surface'}>
            {table}
        </HorizontalScrollArea>
    );
}
