import type { UsageLimit } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { translate } from '../../../i18n';
import { agentUsageLimitDisplayRows, agentUsageLimitRows } from './limit-display';

const NOW = Date.parse('2026-10-11T12:00:00.000Z');

describe('agent usage hover card limit rows', () => {
    it('names the plan before each live window and the reading age', () => {
        const limit: UsageLimit = {
            provider: 'claude',
            observedAt: NOW,
            planType: 'max',
            rateLimitTier: 'default_claude_max_20x',
            windows: [{ windowMinutes: 10_080, usedPercent: 99, resetsAt: NOW + 3_600_000 }],
        };
        expect(agentUsageLimitRows(limit, NOW, '11 seconds ago', translate)).toEqual([
            { label: 'Plan', value: 'Claude Max 20x' },
            { label: 'Weekly limit', value: '1% left · resets in 1h' },
            { label: 'Limits as of', value: '11 seconds ago' },
        ]);
    });

    it('is empty without a reading', () => {
        expect(agentUsageLimitRows(undefined, NOW, undefined, translate)).toEqual([]);
        expect(agentUsageLimitDisplayRows(undefined, NOW, translate)).toEqual([]);
    });

    it('groups multi-pool windows by model group with weekly first and exposes pace markers', () => {
        const limit: UsageLimit = {
            provider: 'antigravity',
            observedAt: NOW,
            windows: [
                {
                    group: 'Gemini',
                    windowMinutes: 300,
                    usedPercent: 0,
                    resetsAt: NOW + 5 * 3_600_000,
                },
                {
                    group: 'Claude & GPT',
                    windowMinutes: 300,
                    usedPercent: 0,
                    resetsAt: NOW + 5 * 3_600_000,
                },
                {
                    group: 'Gemini',
                    windowMinutes: 10_080,
                    usedPercent: 42,
                    resetsAt: NOW + 117 * 3_600_000,
                },
                {
                    group: 'Claude & GPT',
                    windowMinutes: 10_080,
                    usedPercent: 4,
                    resetsAt: NOW + 113 * 3_600_000,
                },
            ],
        };
        const rows = agentUsageLimitDisplayRows(limit, NOW, translate);
        expect(rows.map((row) => row.label)).toEqual(['Gemini', 'Claude & GPT']);
        expect(rows[0]?.windows.map((window) => window.windowName)).toEqual(['Weekly', '5-hour']);
        expect(rows[0]?.windows[0]).toMatchObject({
            remainingPercent: 58,
            evenPacePercent: 70,
            isWarning: false,
        });
        expect(rows[0]?.windows[1]?.evenPacePercent).toBeUndefined();
    });

    it('appends the active custom threshold suffix only when it diverges from defaults', () => {
        const limit: UsageLimit = {
            provider: 'claude',
            observedAt: NOW,
            windows: [
                { windowMinutes: 300, usedPercent: 40, resetsAt: NOW + 3_600_000 },
                { windowMinutes: 10_080, usedPercent: 50, resetsAt: NOW + 86_400_000 },
            ],
        };
        expect(
            agentUsageLimitRows(limit, NOW, undefined, translate, {
                fiveHourMaxPercent: 80,
                weeklyMaxPercent: 99,
            }),
        ).toEqual([
            { label: '5-hour limit', value: '60% left · resets in 1h · max 80%' },
            { label: 'Weekly limit', value: '50% left · resets in 1d 0h' },
        ]);
    });
});
