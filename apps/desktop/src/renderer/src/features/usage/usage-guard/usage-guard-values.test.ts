import { describe, expect, it } from 'vitest';

import {
    customWindowThresholdPercent,
    isProviderUsageGuardModified,
    usageWindowGuardScope,
    windowCapMarkerPercent,
} from './usage-guard-values';

describe('usage-guard-values', () => {
    it('detects when provider guard thresholds differ from shipped defaults', () => {
        expect(
            isProviderUsageGuardModified('claude', {
                fiveHourMaxPercent: null,
                weeklyMaxPercent: 99,
            }),
        ).toBe(false);
        expect(
            isProviderUsageGuardModified('claude', {
                fiveHourMaxPercent: 80,
                weeklyMaxPercent: 99,
            }),
        ).toBe(true);
        expect(
            isProviderUsageGuardModified('antigravity', {
                fiveHourMaxPercent: 97,
                weeklyMaxPercent: 99,
            }),
        ).toBe(false);
        expect(
            isProviderUsageGuardModified('antigravity', {
                fiveHourMaxPercent: 90,
                weeklyMaxPercent: 99,
            }),
        ).toBe(true);
    });

    it('computes cap marker position on a remaining-percent bar only for custom thresholds', () => {
        expect(
            windowCapMarkerPercent('claude', 'weekly', {
                fiveHourMaxPercent: null,
                weeklyMaxPercent: 99,
            }),
        ).toBeUndefined();
        expect(
            windowCapMarkerPercent('claude', 'weekly', {
                fiveHourMaxPercent: null,
                weeklyMaxPercent: 80,
            }),
        ).toBe(20);
        expect(
            windowCapMarkerPercent('antigravity', 'session', {
                fiveHourMaxPercent: 97,
                weeklyMaxPercent: 99,
            }),
        ).toBeUndefined();
        expect(
            windowCapMarkerPercent('antigravity', 'session', {
                fiveHourMaxPercent: 85,
                weeklyMaxPercent: 99,
            }),
        ).toBe(15);
        expect(
            windowCapMarkerPercent('claude', 'session', {
                fiveHourMaxPercent: null,
                weeklyMaxPercent: 99,
            }),
        ).toBeUndefined();
    });

    it('returns the custom threshold only when it differs from the default', () => {
        expect(
            customWindowThresholdPercent('codex', 'weekly', {
                fiveHourMaxPercent: null,
                weeklyMaxPercent: 99,
            }),
        ).toBeUndefined();
        expect(
            customWindowThresholdPercent('codex', 'weekly', {
                fiveHourMaxPercent: null,
                weeklyMaxPercent: 75,
            }),
        ).toBe(75);
        expect(
            customWindowThresholdPercent('codex', 'session', {
                fiveHourMaxPercent: 60,
                weeklyMaxPercent: 99,
            }),
        ).toBe(60);
    });

    it('resolves window guard scope from explicit scope or window duration', () => {
        expect(usageWindowGuardScope({ scope: 'session', windowMinutes: 10_080 })).toBe('session');
        expect(usageWindowGuardScope({ scope: 'weekly', windowMinutes: 300 })).toBe('weekly');
        expect(usageWindowGuardScope({ windowMinutes: 300 })).toBe('session');
        expect(usageWindowGuardScope({ windowMinutes: 10_080 })).toBe('weekly');
        expect(usageWindowGuardScope({ windowMinutes: 60 })).toBeUndefined();
    });
});
