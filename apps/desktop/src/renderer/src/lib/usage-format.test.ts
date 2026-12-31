import { afterEach, describe, expect, it } from 'vitest';

import { translate, useLocaleStore } from '../i18n';
import { formatTime } from './locale-format';
import {
    localizedDuration,
    localizedImminentLimitReset,
    localizedLimitReset,
    localizedLimitWindowName,
    localizedPaceForecast,
    localizedPaceSpan,
    localizedPaceSummary,
    localizedShortLimitWindowName,
} from './usage-format';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe('localized usage format', () => {
    afterEach(() => useLocaleStore.setState({ locale: 'en' }));

    it('words units in English', () => {
        useLocaleStore.setState({ locale: 'en' });
        expect(
            [0, 1, 20_000, 45 * MINUTE, 3 * HOUR, 3 * HOUR + 20 * MINUTE, 1_234 * HOUR].map((ms) =>
                localizedDuration(ms, translate),
            ),
        ).toEqual(['0m', '<1m', '<1m', '45m', '3h', '3h 20m', '1,234h']);
        expect(
            [10_080, 2_880, 300, 45].map((minutes) => localizedLimitWindowName(minutes, translate)),
        ).toEqual(['Weekly', '2-day', '5-hour', '45-minute']);
        expect(
            [10_080, 2_880, 300, 45].map((minutes) =>
                localizedShortLimitWindowName(minutes, translate),
            ),
        ).toEqual(['wk', '2d', '5h', '45m']);
        expect(
            [-1, 0, 30 * MINUTE, 5 * HOUR, 26 * HOUR, 98 * HOUR].map((ms) =>
                localizedLimitReset(ms, 0, translate),
            ),
        ).toEqual([
            'resets now',
            'resets now',
            'resets in 30m',
            'resets in 5h',
            'resets in 1d 2h',
            'resets in 4d 2h',
        ]);
    });

    it('words units in Simplified Chinese', () => {
        useLocaleStore.setState({ locale: 'zh-CN' });
        expect(localizedDuration(3 * HOUR + 20 * MINUTE, translate)).toBe('3 小时 20 分钟');
        expect(localizedLimitWindowName(300, translate)).toBe('5 小时');
        expect(localizedShortLimitWindowName(10_080, translate)).toBe('本周');
        expect(localizedShortLimitWindowName(300, translate)).toBe('5 小时');
        expect(localizedLimitReset(26 * HOUR, 0, translate)).toBe('1 天 2 小时后重置');
        expect(localizedLimitReset(98 * HOUR, 0, translate)).toBe('4 天 2 小时后重置');
    });

    it('returns an imminent reset countdown only below 60 rounded minutes', () => {
        useLocaleStore.setState({ locale: 'en' });
        expect(localizedImminentLimitReset(undefined, 0, translate)).toBeUndefined();
        expect(localizedImminentLimitReset(0, 0, translate)).toBeUndefined();
        expect(localizedImminentLimitReset(20_000, 0, translate)).toBe('resets in <1m');
        expect(localizedImminentLimitReset(10 * MINUTE, 0, translate)).toBe('resets in 10m');
        expect(localizedImminentLimitReset(59 * MINUTE + 20_000, 0, translate)).toBe(
            'resets in 59m',
        );
        expect(localizedImminentLimitReset(59 * MINUTE + 40_000, 0, translate)).toBeUndefined();
        expect(localizedImminentLimitReset(HOUR, 0, translate)).toBeUndefined();

        useLocaleStore.setState({ locale: 'zh-CN' });
        expect(localizedImminentLimitReset(10 * MINUTE, 0, translate)).toBe('10 分钟后重置');
    });

    it('formats pace spans and quantified exhaustion forecasts in English and Simplified Chinese', () => {
        const NOW = Date.parse('2026-10-19T12:00:00.000Z');
        const DAY = 24 * HOUR;

        useLocaleStore.setState({ locale: 'en' });
        expect(localizedPaceSpan(45 * MINUTE, translate)).toBe('45m');
        expect(localizedPaceSpan(2 * DAY, translate)).toBe('2d');
        expect(localizedPaceSpan(2 * DAY + 22 * HOUR, translate)).toBe('2d 22h');

        const multiDayShortfall = {
            window: { windowMinutes: 10_080, usedPercent: 42, resetsAt: NOW + 117 * HOUR },
            evenPacePercent: 70,
            aheadPercent: 12,
            timeToExhaustMs: 70 * HOUR,
            exhaustsAt: NOW + 70 * HOUR,
            earlyByMs: 47 * HOUR,
        };
        expect(localizedPaceSummary(multiDayShortfall, translate)).toBe(
            '12pp ahead of pace · runs out in ~2d 22h, 1d 23h before reset',
        );

        const imminentShortfall = {
            window: { windowMinutes: 10_080, usedPercent: 98, resetsAt: NOW + 45 * HOUR },
            evenPacePercent: 27,
            aheadPercent: 25,
            timeToExhaustMs: 2 * HOUR + 30 * MINUTE,
            exhaustsAt: NOW + 2 * HOUR + 30 * MINUTE,
            earlyByMs: 42 * HOUR + 30 * MINUTE,
        };
        const expectedEnTime = formatTime(imminentShortfall.exhaustsAt, {}, 'en');
        expect(localizedPaceSummary(imminentShortfall, translate)).toBe(
            `25pp ahead of pace · runs out in ~2h 30m (${expectedEnTime}), 1d 19h before reset`,
        );

        const spentShortfall = {
            ...imminentShortfall,
            timeToExhaustMs: 0,
            exhaustsAt: NOW,
            earlyByMs: 2 * DAY,
        };
        expect(localizedPaceForecast(spentShortfall, translate)).toBe(
            'already spent, 2d before reset',
        );
        expect(localizedPaceSummary({ ...multiDayShortfall, aheadPercent: 0 }, translate)).toBe(
            'runs out in ~2d 22h, 1d 23h before reset',
        );

        useLocaleStore.setState({ locale: 'zh-CN' });
        expect(localizedPaceSummary(multiDayShortfall, translate)).toBe(
            '比匀速快 12 个百分点 · 预计约 2 天 22 小时后用完，比重置早 1 天 23 小时',
        );
        const expectedZhTime = formatTime(imminentShortfall.exhaustsAt, {}, 'zh-CN');
        expect(localizedPaceSummary(imminentShortfall, translate)).toBe(
            `比匀速快 25 个百分点 · 预计约 2 小时 30 分钟后用完（${expectedZhTime}），比重置早 1 天 19 小时`,
        );
        expect(localizedPaceForecast(spentShortfall, translate)).toBe(
            '已提前用完，距重置还有 2 天',
        );
    });
});
