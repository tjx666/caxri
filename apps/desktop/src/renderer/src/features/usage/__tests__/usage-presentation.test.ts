import { LIMIT_WARNING_PERCENT } from '@caxri/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { translate } from '../../../i18n';
import { useLocaleStore } from '../../../i18n/locale-store';
import {
    displayModelName,
    formatCacheTtl,
    formatCacheTtlTooltip,
    formatModelUnitPriceCompact,
    formatModelUnitPriceTooltip,
    formatPerMillionUsd,
    limitBarTone,
    pullRequestTileDetail,
    usageRowStatusLabel,
    usageSessionTitle,
    usageShare,
    usageShareBasis,
    usageShareCaption,
    usageShareLabel,
} from '../usage-presentation';

describe('plan limit bar tone', () => {
    it('draws a limit as a chart quantity until it nears the cap or custom threshold', () => {
        expect(limitBarTone(0)).toBe('chart');
        expect(limitBarTone(LIMIT_WARNING_PERCENT - 0.5)).toBe('chart');
        expect(limitBarTone(LIMIT_WARNING_PERCENT)).toBe('warning');
        expect(limitBarTone(100)).toBe('warning');
        expect(limitBarTone(79, 80)).toBe('chart');
        expect(limitBarTone(80, 80)).toBe('warning');
        expect(limitBarTone(85, null)).toBe('chart');
    });
});

describe('share bars', () => {
    const coverage = (unpricedModels: string[]) => ({
        coverage: {
            agentSessions: 1,
            unavailable: 0,
            pendingScans: 0,
            pendingPullRequests: 0,
            unpricedModels,
        },
    });

    it('draws shares from cost only when every model is priced', () => {
        expect(usageShareBasis({ ...coverage([]), totals: { costUsd: 4 } })).toBe('cost');
        expect(usageShareBasis({ ...coverage(['mystery-model']), totals: { costUsd: 4 } })).toBe(
            'tokens',
        );
        expect(usageShareBasis({ ...coverage([]), totals: { costUsd: 0 } })).toBe('tokens');
    });

    it('falls back to tokens so unpriced rows with tokens still get a bar', () => {
        const total = { costUsd: 0, tokens: 400 };
        expect(usageShare({ costUsd: 0, tokens: 100 }, total, 'tokens')).toBe(0.25);
        expect(usageShare({ costUsd: 1, tokens: 100 }, { costUsd: 4, tokens: 400 }, 'cost')).toBe(
            0.25,
        );
        expect(usageShare({ costUsd: 0, tokens: 0 }, { costUsd: 0, tokens: 0 }, 'tokens')).toBe(0);
    });
});

describe('pull request tile detail', () => {
    const lines = String;

    it('leaves out a line count that changed nothing', () => {
        expect(
            pullRequestTileDetail(
                translate,
                { linesAdded: 0, linesDeleted: 0, pullRequestsCreated: 1200 },
                lines,
            ),
        ).toEqual(['1,200 opened']);
    });

    it('keeps the line count and the opened count as separate facts', () => {
        expect(
            pullRequestTileDetail(
                translate,
                { linesAdded: 12, linesDeleted: 3, pullRequestsCreated: 2 },
                lines,
            ),
        ).toEqual(['+12 -3 lines', '2 opened']);
    });
});

describe('usage row status labels', () => {
    it('names every state a muted row stands for', () => {
        expect(
            usageRowStatusLabel(translate, {
                isRemoved: true,
                isOutsideCaxri: false,
                kind: 'project',
            }),
        ).toBe('Removed');
        expect(
            usageRowStatusLabel(translate, {
                isRemoved: false,
                isOutsideCaxri: true,
                kind: 'project',
            }),
        ).toBeUndefined();
        expect(
            usageRowStatusLabel(translate, {
                isDeleted: true,
                isOutsideCaxri: false,
                kind: 'session',
            }),
        ).toBe('Deleted');
        expect(
            usageRowStatusLabel(translate, {
                isDeleted: false,
                isOutsideCaxri: true,
                kind: 'session',
            }),
        ).toBe('Outside Caxri');
        expect(
            usageRowStatusLabel(translate, {
                isDeleted: false,
                isOutsideCaxri: false,
                kind: 'session',
            }),
        ).toBeUndefined();
    });
});

describe('session row title', () => {
    const row = (title: string, flags: { isDeleted?: boolean; isOutsideCaxri?: boolean } = {}) => ({
        title,
        isDeleted: flags.isDeleted ?? false,
        isOutsideCaxri: flags.isOutsideCaxri ?? false,
    });

    afterEach(() => {
        useLocaleStore.setState({ locale: 'en' });
    });

    it('translates the unnamed placeholder and the deleted title into the UI language', () => {
        useLocaleStore.setState({ locale: 'zh-CN' });
        expect(usageSessionTitle(translate, row('Untitled'))).toBe('未命名');
        expect(usageSessionTitle(translate, row('Deleted Session', { isDeleted: true }))).toBe(
            '已删除的会话',
        );
        useLocaleStore.setState({ locale: 'en' });
        expect(usageSessionTitle(translate, row('Untitled'))).toBe('Untitled');
        expect(usageSessionTitle(translate, row('Deleted Session', { isDeleted: true }))).toBe(
            'Deleted Session',
        );
    });

    it('keeps a named Session and an outside folder name as written', () => {
        useLocaleStore.setState({ locale: 'zh-CN' });
        expect(usageSessionTitle(translate, row('Fix login flow'))).toBe('Fix login flow');
        expect(usageSessionTitle(translate, row('Untitled', { isOutsideCaxri: true }))).toBe(
            'Untitled',
        );
    });
});

describe('share basis wording', () => {
    it('names what the bars measure in the caption and on each bar', () => {
        expect(usageShareCaption(translate, 'cost')).toBe('Share of cost');
        expect(usageShareCaption(translate, 'tokens')).toBe('Share of tokens');
        expect(usageShareLabel(translate, 0.42, 'cost')).toBe('42% of cost');
        expect(usageShareLabel(translate, 0.05, 'tokens')).toBe('5.0% of tokens');
    });
});

describe('model display, unit price, and cache TTL formatters', () => {
    afterEach(() => {
        useLocaleStore.setState({ locale: 'en' });
    });

    it('prefers resolvedModel and formats per-1M unit prices concisely', () => {
        expect(displayModelName('gemini-flash-worker-agy', 'gemini-helium')).toBe('gemini-helium');
        expect(displayModelName('claude-sonnet-4-5')).toBe('claude-sonnet-4-5');
        expect(formatPerMillionUsd(0)).toBe('$0');
        expect(formatPerMillionUsd(4)).toBe('$4');
        expect(formatPerMillionUsd(0.075)).toBe('$0.075');
        expect(formatPerMillionUsd(0.0001)).toBe('<$0.001');

        const price = {
            inputPerMillionUsd: 1.5,
            outputPerMillionUsd: 7.5,
            cacheReadPerMillionUsd: 0.075,
        };
        expect(formatModelUnitPriceCompact(translate, price)).toBe('$1.5 / $7.5 /1M');
        expect(formatModelUnitPriceTooltip(translate, price)).toBe(
            'In $1.5/1M · Out $7.5/1M · Cache read $0.075/1M',
        );
    });

    it('distinguishes exact, estimated, and unlimited cache TTLs in both locales', () => {
        expect(formatCacheTtl(translate, { kind: 'exact', minutes: 60 })).toBe('1h');
        expect(formatCacheTtl(translate, { kind: 'estimated', minutes: 60 })).toBe('~1h');
        expect(formatCacheTtl(translate, { kind: 'unlimited' })).toBe('Unlimited');
        expect(formatCacheTtlTooltip(translate, { kind: 'exact', minutes: 5 })).toContain('5m');
        expect(formatCacheTtlTooltip(translate, { kind: 'estimated', minutes: 30 })).toContain(
            '~30m',
        );

        useLocaleStore.setState({ locale: 'zh-CN' });
        expect(formatCacheTtl(translate, { kind: 'estimated', minutes: 60 })).toBe('约 1 小时');
        expect(formatCacheTtl(translate, { kind: 'unlimited' })).toBe('不限期');
    });
});
