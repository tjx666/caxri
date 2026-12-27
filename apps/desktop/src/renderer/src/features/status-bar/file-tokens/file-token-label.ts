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

/**
 * Visible status-bar label: `5.06k tokens`, `1 token`, or `142 / 5.06k tokens` with a selection.
 */
export function fileTokenChipLabel(total: number, selected?: number): string {
    const noun = total === 1 ? 'token' : 'tokens';
    if (selected !== undefined) {
        return `${formatCompactTokenCount(selected)} / ${formatCompactTokenCount(total)} ${noun}`;
    }
    return `${formatCompactTokenCount(total)} ${noun}`;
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

export interface FileTokenPresentationInput {
    activeEncoding: FileTokenEncoding;
    counts: FileTokenCounts;
    metrics: FileTextMetrics;
    selectedCharacters: number;
    selectedCounts: FileTokenCounts | undefined;
    t: Translate;
}

/**
 * Builds the `StructuredTooltip` content displaying exact counts for both tokenizers plus file character, line, and
 * UTF-8 byte metrics.
 */
export function fileTokenTooltipData({
    activeEncoding,
    counts,
    metrics,
    selectedCharacters,
    selectedCounts,
    t,
}: FileTokenPresentationInput): StructuredTooltipData {
    const activeLabel = fileTokenEncodingLabel(activeEncoding, t);
    const secondary = otherEncoding(activeEncoding);
    const secondaryLabel = fileTokenEncodingLabel(secondary, t);
    const activeTotal = counts[activeEncoding];
    const activeSelected = selectedCounts?.[activeEncoding];
    const secondaryTotal = counts[secondary];
    const secondarySelected = selectedCounts?.[secondary];
    const title =
        activeSelected !== undefined
            ? t('statusBar.file.tokens.titleSelected', {
                  selected: formatCount(activeSelected, t.locale),
                  total: formatCount(activeTotal, t.locale),
              })
            : t(
                  activeTotal === 1
                      ? 'statusBar.file.tokens.titleOne'
                      : 'statusBar.file.tokens.titleOther',
                  { count: formatCount(activeTotal, t.locale) },
              );
    return {
        eyebrow: t('statusBar.file.tokens.eyebrow', { tokenizer: activeLabel }),
        title,
        rows: [
            {
                label: activeLabel,
                value: formatExactCountPair(activeTotal, activeSelected, t),
            },
            {
                label: secondaryLabel,
                value: formatExactCountPair(secondaryTotal, secondarySelected, t),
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
                value: formatCount(metrics.lines, t.locale),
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
