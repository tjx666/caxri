import { interpolate } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { translate, withLocale } from '../../../i18n';
import { zhCNResources } from '../../../i18n/locales/zh-cn';
import {
    fileTokenAriaLabel,
    fileTokenChipLabel,
    fileTokenTooltipData,
    formatCompactTokenCount,
} from './file-token-label';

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
    it('uses singular only for a total of 1 token and supports selections', () => {
        expect(fileTokenChipLabel(0)).toBe('0 tokens');
        expect(fileTokenChipLabel(1)).toBe('1 token');
        expect(fileTokenChipLabel(5_062)).toBe('5.06k tokens');
        expect(fileTokenChipLabel(5_062, 142)).toBe('142 / 5.06k tokens');
        expect(fileTokenChipLabel(1, 1)).toBe('1 / 1 token');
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

    it('formats selected pairs in Simplified Chinese when OpenAI is active', () => {
        const selectedCounts = { claude: 150, openai: 142 };
        const tooltip = fileTokenTooltipData({
            activeEncoding: 'openai',
            counts,
            metrics,
            selectedCharacters: 612,
            selectedCounts,
            t: zhCN,
        });
        expect(tooltip.eyebrow).toBe('文件 Token · OpenAI (o200k_base)');
        expect(tooltip.title).toBe('142 / 4,810 个 Token');
        expect(tooltip.rows?.[0]).toEqual({ label: 'OpenAI (o200k_base)', value: '142 / 4,810' });
        expect(tooltip.rows?.[1]).toEqual({ label: 'Claude (v4.8/v5)', value: '150 / 5,062' });
        expect(tooltip.rows?.[2]).toEqual({ label: '字符数', value: '612 / 18,240' });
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
