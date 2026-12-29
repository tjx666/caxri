import { formatBytes } from '@caxri/utils';

import type { StructuredTooltipData } from '../../../components/structured-tooltip';
import type { Translate } from '../../../i18n';
import { formatCount } from '../../../lib/locale-format';
import type {
    FileTextMetrics,
    FileTokenCounts,
    FileTokenEncoding,
} from '../../editor/token-count/file-token-metrics';

function stripTrailingDecimals(fixed: string): string {
    return fixed.replace(/\.?0+$/u, '');
}

/**
 * Compact file token count matching `vscode-neo-file-utils`: exact integers below 1,000, and `k` / `M` suffixes with up
 * to two decimals (trailing zeros stripped), e.g. `5.06k`.
 */
export function formatCompactTokenCount(count: number): string {
    const rounded = Math.max(0, Math.round(count));
    if (rounded < 1_000) return String(rounded);
    if (rounded < 999_995) return `${stripTrailingDecimals((rounded / 1_000).toFixed(2))}k`;
    return `${stripTrailingDecimals((rounded / 1_000_000).toFixed(2))}M`;
}

export interface FileTokenChipLabelInput {
    activeEncoding: FileTokenEncoding;
    isManualOverride: boolean;
    isSelectionPending?: boolean;
    selected?: number;
    t: Translate;
    total: number;
}

function fileTokenShortEncodingLabel(encoding: FileTokenEncoding, t: Translate): string {
    return t(
        encoding === 'claude'
            ? 'statusBar.file.tokens.shortClaude'
            : 'statusBar.file.tokens.shortOpenAI',
    );
}

/**
 * Visible status-bar label routed through i18n, e.g. `5.06k tokens`, `5.06k Token`, `142 / 5.06k tokens`, or `… / 5.06k
 * tokens` while a selection count is debouncing. Appends a compact tokenizer suffix only when a manual override differs
 * from the Session default.
 */
export function fileTokenChipLabel({
    activeEncoding,
    isManualOverride,
    isSelectionPending = false,
    selected,
    t,
    total,
}: FileTokenChipLabelInput): string {
    const compactTotal = formatCompactTokenCount(total);
    let label: string;
    if (selected !== undefined) {
        label = t('statusBar.file.tokens.chipSelected', {
            selected: formatCompactTokenCount(selected),
            total: compactTotal,
        });
    } else if (isSelectionPending) {
        label = t('statusBar.file.tokens.chipSelected', {
            selected: '…',
            total: compactTotal,
        });
    } else {
        label = t(
            total === 1 ? 'statusBar.file.tokens.chipOne' : 'statusBar.file.tokens.chipOther',
            { count: compactTotal },
        );
    }
    if (!isManualOverride) return label;
    return t('statusBar.file.tokens.chipOverride', {
        label,
        tokenizer: fileTokenShortEncodingLabel(activeEncoding, t),
    });
}

function fileTokenEncodingLabel(encoding: FileTokenEncoding, t: Translate): string {
    return t(
        encoding === 'claude'
            ? 'statusBar.file.tokens.tokenizerClaude'
            : 'statusBar.file.tokens.tokenizerOpenAI',
    );
}

function otherEncoding(encoding: FileTokenEncoding): FileTokenEncoding {
    return encoding === 'claude' ? 'openai' : 'claude';
}

function formatExactCountPair(total: number, selected: number | undefined, t: Translate): string {
    if (selected !== undefined) {
        return `${formatCount(selected, t.locale)} / ${formatCount(total, t.locale)}`;
    }
    return formatCount(total, t.locale);
}

function formatExactTokenPair(
    total: number,
    selected: number | undefined,
    isSelectionPending: boolean,
    t: Translate,
): string {
    if (selected !== undefined) {
        return `${formatCount(selected, t.locale)} / ${formatCount(total, t.locale)}`;
    }
    if (isSelectionPending) return `… / ${formatCount(total, t.locale)}`;
    return formatCount(total, t.locale);
}

export interface FileTokenPresentationInput {
    activeEncoding: FileTokenEncoding;
    counts: FileTokenCounts;
    isSelectionPending?: boolean;
    metrics: FileTextMetrics;
    selectedCharacters: number;
    selectedCounts: FileTokenCounts | undefined;
    selectedLines?: number;
    t: Translate;
}

export interface SkippedFileTokenTooltipInput {
    metrics: FileTextMetrics;
    selectedCharacters: number;
    selectedLines?: number;
    t: Translate;
}

function validSelectedLineCount(
    selectedCharacters: number,
    selectedLines: number | undefined,
): number | undefined {
    if (selectedLines === undefined) return undefined;
    if (selectedCharacters <= 0 || selectedLines <= 0) return undefined;
    return selectedLines;
}

/**
 * Builds the `StructuredTooltip` content displaying exact counts for both tokenizers plus file character, line, and
 * UTF-8 byte metrics.
 */
export function fileTokenTooltipData({
    activeEncoding,
    counts,
    isSelectionPending = false,
    metrics,
    selectedCharacters,
    selectedCounts,
    selectedLines,
    t,
}: FileTokenPresentationInput): StructuredTooltipData {
    const activeLabel = fileTokenEncodingLabel(activeEncoding, t);
    const secondary = otherEncoding(activeEncoding);
    const secondaryLabel = fileTokenEncodingLabel(secondary, t);
    const activeTotal = counts[activeEncoding];
    const activeSelected = selectedCounts?.[activeEncoding];
    const secondaryTotal = counts[secondary];
    const secondarySelected = selectedCounts?.[secondary];
    const validSelectedLines = validSelectedLineCount(selectedCharacters, selectedLines);
    let title: string;
    if (activeSelected !== undefined) {
        title = t('statusBar.file.tokens.titleSelected', {
            selected: formatCount(activeSelected, t.locale),
            total: formatCount(activeTotal, t.locale),
        });
    } else if (isSelectionPending) {
        title = t('statusBar.file.tokens.titleSelected', {
            selected: '…',
            total: formatCount(activeTotal, t.locale),
        });
    } else {
        title = t(
            activeTotal === 1
                ? 'statusBar.file.tokens.titleOne'
                : 'statusBar.file.tokens.titleOther',
            { count: formatCount(activeTotal, t.locale) },
        );
    }
    return {
        eyebrow: t('statusBar.file.tokens.eyebrow', { tokenizer: activeLabel }),
        title,
        rows: [
            {
                label: activeLabel,
                value: formatExactTokenPair(activeTotal, activeSelected, isSelectionPending, t),
            },
            {
                label: secondaryLabel,
                value: formatExactTokenPair(
                    secondaryTotal,
                    secondarySelected,
                    isSelectionPending,
                    t,
                ),
            },
            {
                label: t('statusBar.file.tokens.characters'),
                value: formatExactCountPair(
                    metrics.characters,
                    selectedCharacters > 0 ? selectedCharacters : undefined,
                    t,
                ),
            },
            {
                label: t('statusBar.file.tokens.lines'),
                value: formatExactCountPair(metrics.lines, validSelectedLines, t),
            },
            {
                label: t('statusBar.file.tokens.size'),
                value: formatBytes(metrics.utf8Bytes),
            },
        ],
        notes: [t('statusBar.file.tokens.methodNote')],
        hint: t('statusBar.file.tokens.clickToSwitch', { tokenizer: secondaryLabel }),
    };
}

/**
 * Builds the `StructuredTooltip` content for files exceeding `MAX_TOKEN_COUNT_CHARS`, explaining why offline
 * tokenization was skipped while still reporting exact character, line, and UTF-8 byte metrics.
 */
export function skippedFileTokenTooltipData({
    metrics,
    selectedCharacters,
    selectedLines,
    t,
}: SkippedFileTokenTooltipInput): StructuredTooltipData {
    const validSelectedLines = validSelectedLineCount(selectedCharacters, selectedLines);
    return {
        title: t('statusBar.file.tokens.skippedTitle'),
        rows: [
            {
                label: t('statusBar.file.tokens.characters'),
                value: formatExactCountPair(
                    metrics.characters,
                    selectedCharacters > 0 ? selectedCharacters : undefined,
                    t,
                ),
            },
            {
                label: t('statusBar.file.tokens.lines'),
                value: formatExactCountPair(metrics.lines, validSelectedLines, t),
            },
            {
                label: t('statusBar.file.tokens.size'),
                value: formatBytes(metrics.utf8Bytes),
            },
        ],
        notes: [t('statusBar.file.tokens.skippedNote')],
    };
}

/**
 * Accessible name matching the hover tooltip's active tokenizer, exact count, and click action.
 */
export function fileTokenAriaLabel({
    activeEncoding,
    counts,
    selectedCounts,
    t,
}: Pick<FileTokenPresentationInput, 'activeEncoding' | 'counts' | 'selectedCounts' | 't'>): string {
    const activeLabel = fileTokenEncodingLabel(activeEncoding, t);
    const hint = t('statusBar.file.tokens.clickToSwitch', {
        tokenizer: fileTokenEncodingLabel(otherEncoding(activeEncoding), t),
    });
    const total = counts[activeEncoding];
    const selected = selectedCounts?.[activeEncoding];
    if (selected !== undefined) {
        return t('statusBar.file.tokens.ariaLabelSelected', {
            tokenizer: activeLabel,
            selected: formatCount(selected, t.locale),
            total: formatCount(total, t.locale),
            hint,
        });
    }
    return t('statusBar.file.tokens.ariaLabel', {
        tokenizer: activeLabel,
        count: formatCount(total, t.locale),
        hint,
    });
}
