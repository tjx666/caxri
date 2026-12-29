import { interpolate } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { translate, withLocale } from '../../../i18n';
import { zhCNResources } from '../../../i18n/locales/zh-cn';
import {
    fileTokenAriaLabel,
    fileTokenChipLabel,
    fileTokenTooltipData,
    formatCompactTokenCount,
    skippedFileTokenTooltipData,
} from './file-token-label';
import { parseSelectionSnapshot, resolveSelectedTokenState } from './use-file-token-count';

const en = translate;
const chinese: Record<string, string> = zhCNResources;
const zhCN = withLocale((key, parameters) => interpolate(chinese[key] ?? key, parameters), 'zh-CN');

describe('formatCompactTokenCount', () => {
    it('formats exact integers below 1,000 and strips trailing decimals for k and M', () => {
        expect(formatCompactTokenCount(-5)).toBe('0');
        expect(formatCompactTokenCount(0)).toBe('0');
        expect(formatCompactTokenCount(1)).toBe('1');
        expect(formatCompactTokenCount(999)).toBe('999');
        expect(formatCompactTokenCount(1_000)).toBe('1k');
        expect(formatCompactTokenCount(1_200)).toBe('1.2k');
        expect(formatCompactTokenCount(5_062)).toBe('5.06k');
        expect(formatCompactTokenCount(12_340)).toBe('12.34k');
        expect(formatCompactTokenCount(999_994)).toBe('999.99k');
        expect(formatCompactTokenCount(999_995)).toBe('1M');
        expect(formatCompactTokenCount(1_000_000)).toBe('1M');
        expect(formatCompactTokenCount(1_254_000)).toBe('1.25M');
    });
});

describe('fileTokenChipLabel', () => {
    it('formats localized chip labels in English and Simplified Chinese with optional selection and pending state', () => {
        expect(
            fileTokenChipLabel({
                activeEncoding: 'openai',
                isManualOverride: false,
                t: en,
                total: 0,
            }),
        ).toBe('0 tokens');
        expect(
            fileTokenChipLabel({
                activeEncoding: 'openai',
                isManualOverride: false,
                t: en,
                total: 1,
            }),
        ).toBe('1 token');
        expect(
            fileTokenChipLabel({
                activeEncoding: 'claude',
                isManualOverride: false,
                t: en,
                total: 5_062,
            }),
        ).toBe('5.06k tokens');
        expect(
            fileTokenChipLabel({
                activeEncoding: 'claude',
                isManualOverride: false,
                selected: 142,
                t: en,
                total: 5_062,
            }),
        ).toBe('142 / 5.06k tokens');
        expect(
            fileTokenChipLabel({
                activeEncoding: 'claude',
                isManualOverride: false,
                isSelectionPending: true,
                t: en,
                total: 5_062,
            }),
        ).toBe('… / 5.06k tokens');
        expect(
            fileTokenChipLabel({
                activeEncoding: 'claude',
                isManualOverride: false,
                t: zhCN,
                total: 5_062,
            }),
        ).toBe('5.06k Token');
        expect(
            fileTokenChipLabel({
                activeEncoding: 'claude',
                isManualOverride: false,
                selected: 142,
                t: zhCN,
                total: 5_062,
            }),
        ).toBe('142 / 5.06k Token');
    });

    it('appends the compact tokenizer suffix only when a manual override is active', () => {
        expect(
            fileTokenChipLabel({
                activeEncoding: 'openai',
                isManualOverride: true,
                t: en,
                total: 11,
            }),
        ).toBe('11 tokens · OpenAI');
        expect(
            fileTokenChipLabel({
                activeEncoding: 'claude',
                isManualOverride: true,
                t: en,
                total: 29,
            }),
        ).toBe('29 tokens · Claude');
        expect(
            fileTokenChipLabel({
                activeEncoding: 'openai',
                isManualOverride: true,
                t: zhCN,
                total: 11,
            }),
        ).toBe('11 Token · OpenAI');
        expect(
            fileTokenChipLabel({
                activeEncoding: 'openai',
                isManualOverride: true,
                isSelectionPending: true,
                t: en,
                total: 5_062,
            }),
        ).toBe('… / 5.06k tokens · OpenAI');
    });
});

describe('fileTokenTooltipData and fileTokenAriaLabel', () => {
    const counts = { claude: 5_062, openai: 4_810 };
    const metrics = { characters: 18_240, lines: 320, utf8Bytes: 22_630 };

    it('puts the active tokenizer first in English without selection', () => {
        const tooltip = fileTokenTooltipData({
            activeEncoding: 'claude',
            counts,
            metrics,
            selectedCharacters: 0,
            selectedCounts: undefined,
            t: en,
        });
        expect(tooltip.eyebrow).toBe('File tokens · Claude (v4.8/v5)');
        expect(tooltip.title).toBe('5,062 tokens');
        expect(tooltip.rows).toEqual([
            { label: 'Claude (v4.8/v5)', value: '5,062' },
            { label: 'OpenAI (o200k_base)', value: '4,810' },
            { label: 'Characters', value: '18,240' },
            { label: 'Lines', value: '320' },
            { label: 'Size', value: '22.1 KB' },
        ]);
        expect(tooltip.hint).toBe('Click to display OpenAI (o200k_base)');
        expect(
            fileTokenAriaLabel({
                activeEncoding: 'claude',
                counts,
                selectedCounts: undefined,
                t: en,
            }),
        ).toBe('File tokens · Claude (v4.8/v5): 5,062. Click to display OpenAI (o200k_base)');
    });

    it('formats selected pairs including selected lines in Simplified Chinese when OpenAI is active', () => {
        const selectedCounts = { claude: 150, openai: 142 };
        const tooltip = fileTokenTooltipData({
            activeEncoding: 'openai',
            counts,
            metrics,
            selectedCharacters: 612,
            selectedCounts,
            selectedLines: 40,
            t: zhCN,
        });
        expect(tooltip.eyebrow).toBe('文件 Token · OpenAI (o200k_base)');
        expect(tooltip.title).toBe('142 / 4,810 个 Token');
        expect(tooltip.rows?.[0]).toEqual({ label: 'OpenAI (o200k_base)', value: '142 / 4,810' });
        expect(tooltip.rows?.[1]).toEqual({ label: 'Claude (v4.8/v5)', value: '150 / 5,062' });
        expect(tooltip.rows?.[2]).toEqual({ label: '字符数', value: '612 / 18,240' });
        expect(tooltip.rows?.[3]).toEqual({ label: '行数', value: '40 / 320' });
        expect(tooltip.hint).toBe('点击切换显示 Claude (v4.8/v5)');
        expect(
            fileTokenAriaLabel({
                activeEncoding: 'openai',
                counts,
                selectedCounts,
                t: zhCN,
            }),
        ).toBe(
            '文件 Token · OpenAI (o200k_base)：已选择 142 / 共 4,810。点击切换显示 Claude (v4.8/v5)',
        );
    });

    it('shows honest pending ellipsis in tooltip rows while selection tokenization is debouncing', () => {
        const tooltip = fileTokenTooltipData({
            activeEncoding: 'claude',
            counts,
            isSelectionPending: true,
            metrics,
            selectedCharacters: 612,
            selectedCounts: undefined,
            selectedLines: 12,
            t: en,
        });
        expect(tooltip.title).toBe('… / 5,062 tokens');
        expect(tooltip.rows?.[0]).toEqual({ label: 'Claude (v4.8/v5)', value: '… / 5,062' });
        expect(tooltip.rows?.[1]).toEqual({ label: 'OpenAI (o200k_base)', value: '… / 4,810' });
        expect(tooltip.rows?.[3]).toEqual({ label: 'Lines', value: '12 / 320' });
    });

    it('uses singular English title for 1 token', () => {
        const tooltip = fileTokenTooltipData({
            activeEncoding: 'openai',
            counts: { claude: 1, openai: 1 },
            metrics: { characters: 1, lines: 1, utf8Bytes: 1 },
            selectedCharacters: 0,
            selectedCounts: undefined,
            t: en,
        });
        expect(tooltip.title).toBe('1 token');
    });
});

describe('skippedFileTokenTooltipData', () => {
    it('explains why tokenization was skipped while reporting exact file metrics', () => {
        const tooltip = skippedFileTokenTooltipData({
            metrics: { characters: 10_500_000, lines: 120_000, utf8Bytes: 10_500_000 },
            selectedCharacters: 250,
            selectedLines: 5,
            t: en,
        });
        expect(tooltip.title).toBe('Token count skipped');
        expect(tooltip.rows).toEqual([
            { label: 'Characters', value: '250 / 10,500,000' },
            { label: 'Lines', value: '5 / 120,000' },
            { label: 'Size', value: '10.0 MB' },
        ]);
        expect(tooltip.notes).toEqual([
            'Files larger than 10M characters skip offline tokenization to keep the editor responsive.',
        ]);

        const chineseTooltip = skippedFileTokenTooltipData({
            metrics: { characters: 10_500_000, lines: 120_000, utf8Bytes: 10_500_000 },
            selectedCharacters: 0,
            t: zhCN,
        });
        expect(chineseTooltip.title).toBe('已跳过 Token 计数');
        expect(chineseTooltip.rows?.[0]).toEqual({ label: '字符数', value: '10,500,000' });
        expect(chineseTooltip.rows?.[1]).toEqual({ label: '行数', value: '120,000' });
    });
});

describe('parseSelectionSnapshot', () => {
    it('parses valid offset and line spans and computes inclusive selected lines', () => {
        expect(parseSelectionSnapshot('10:42:3:3', 100)).toEqual({
            startOffset: 10,
            endOffset: 42,
            selectedCharacters: 32,
            selectedLines: 1,
        });
        expect(parseSelectionSnapshot('0:120:5:44', 200)).toEqual({
            startOffset: 0,
            endOffset: 120,
            selectedCharacters: 120,
            selectedLines: 40,
        });
    });

    it('rejects empty, malformed, collapsed, or out-of-range selections', () => {
        expect(parseSelectionSnapshot('', 100)).toBeUndefined();
        expect(parseSelectionSnapshot('10:20', 100)).toBeUndefined();
        expect(parseSelectionSnapshot('20:20:1:1', 100)).toBeUndefined();
        expect(parseSelectionSnapshot('25:20:1:1', 100)).toBeUndefined();
        expect(parseSelectionSnapshot('0:101:1:2', 100)).toBeUndefined();
    });
});

describe('resolveSelectedTokenState', () => {
    const staleState = {
        documentKey: 'scope:file.ts',
        selectionKey: '0:10:100',
        content: 'hello world',
        counts: { claude: 4, openai: 3 },
    };

    it('reports neither pending nor selected counts when selection is collapsed', () => {
        expect(
            resolveSelectedTokenState('scope:file.ts', undefined, 'hello world', staleState),
        ).toEqual({
            isSelectionPending: false,
            selectedCounts: undefined,
        });
    });

    it('returns exact counts only when document, selection span, and text all match', () => {
        expect(
            resolveSelectedTokenState('scope:file.ts', '0:10:100', 'hello world', staleState),
        ).toEqual({
            isSelectionPending: false,
            selectedCounts: { claude: 4, openai: 3 },
        });
    });

    it('marks selection pending instead of reusing a stale count for a different range or edited content', () => {
        expect(
            resolveSelectedTokenState('scope:file.ts', '0:25:100', 'hello world', staleState),
        ).toEqual({
            isSelectionPending: true,
            selectedCounts: undefined,
        });
        expect(
            resolveSelectedTokenState('scope:file.ts', '0:10:100', 'hello world!', staleState),
        ).toEqual({
            isSelectionPending: true,
            selectedCounts: undefined,
        });
        expect(
            resolveSelectedTokenState('scope:other.ts', '0:10:100', 'hello world', staleState),
        ).toEqual({
            isSelectionPending: true,
            selectedCounts: undefined,
        });
    });
});
