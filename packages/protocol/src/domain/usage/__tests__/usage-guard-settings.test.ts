import { describe, expect, it } from 'vitest';

import { appSettingsFileSchema } from '../../../configuration/settings-schema.js';
import {
    defaultAgentUsageGuardSettings,
    defaultUsageGuardPercent,
    isCustomUsageGuardThreshold,
    parseUsageGuardPercentInput,
    usageGuardReservePercent,
    usageGuardThresholdForWindow,
} from '../usage-guard-settings.js';

describe('usage-guard-settings', () => {
    it('returns shipped defaults per provider', () => {
        expect(defaultAgentUsageGuardSettings('antigravity')).toEqual({
            fiveHourMaxPercent: 97,
            weeklyMaxPercent: 99,
        });
        expect(defaultAgentUsageGuardSettings('claude')).toEqual({
            fiveHourMaxPercent: null,
            weeklyMaxPercent: 99,
        });
        expect(defaultAgentUsageGuardSettings('codex')).toEqual({
            fiveHourMaxPercent: null,
            weeklyMaxPercent: 99,
        });
        expect(defaultAgentUsageGuardSettings('grok')).toEqual({
            fiveHourMaxPercent: null,
            weeklyMaxPercent: null,
        });
    });

    it('resolves default and active thresholds by window', () => {
        expect(defaultUsageGuardPercent('antigravity', 'session')).toBe(97);
        expect(defaultUsageGuardPercent('claude', 'session')).toBeNull();
        expect(defaultUsageGuardPercent('codex', 'weekly')).toBe(99);
        expect(
            usageGuardThresholdForWindow(
                { fiveHourMaxPercent: 80, weeklyMaxPercent: 90 },
                'session',
            ),
        ).toBe(80);
        expect(
            usageGuardThresholdForWindow(
                { fiveHourMaxPercent: 80, weeklyMaxPercent: 90 },
                'weekly',
            ),
        ).toBe(90);
    });

    it('detects custom thresholds and calculates reserve percent', () => {
        expect(isCustomUsageGuardThreshold('claude', 'weekly', 99)).toBe(false);
        expect(isCustomUsageGuardThreshold('claude', 'weekly', 85)).toBe(true);
        expect(isCustomUsageGuardThreshold('claude', 'session', 80)).toBe(true);
        expect(isCustomUsageGuardThreshold('antigravity', 'session', 97)).toBe(false);
        expect(isCustomUsageGuardThreshold('antigravity', 'session', undefined)).toBe(false);
        expect(usageGuardReservePercent(85)).toBe(15);
        expect(usageGuardReservePercent(100)).toBe(0);
    });

    it('parses user percentage input strictly', () => {
        expect(parseUsageGuardPercentInput('')).toEqual({ ok: true, value: null });
        expect(parseUsageGuardPercentInput(' '.repeat(3))).toEqual({ ok: true, value: null });
        expect(parseUsageGuardPercentInput('1')).toEqual({ ok: true, value: 1 });
        expect(parseUsageGuardPercentInput('80')).toEqual({ ok: true, value: 80 });
        expect(parseUsageGuardPercentInput(' 99 ')).toEqual({ ok: true, value: 99 });
        expect(parseUsageGuardPercentInput('0')).toEqual({ ok: false });
        expect(parseUsageGuardPercentInput('100')).toEqual({ ok: false });
        expect(parseUsageGuardPercentInput('80.5')).toEqual({ ok: false });
        expect(parseUsageGuardPercentInput('-5')).toEqual({ ok: false });
        expect(parseUsageGuardPercentInput('abc')).toEqual({ ok: false });
    });

    it('merges partial settings.jsonc usageGuard overrides over provider defaults', () => {
        const parsed = appSettingsFileSchema.parse({
            'agents.providers': {
                codex: { usageGuard: { fiveHourMaxPercent: 80 } },
                antigravity: { usageGuard: { weeklyMaxPercent: 85 } },
            },
        });
        expect(parsed['agents.providers'].codex.usageGuard).toEqual({
            fiveHourMaxPercent: 80,
            weeklyMaxPercent: 99,
        });
        expect(parsed['agents.providers'].antigravity.usageGuard).toEqual({
            fiveHourMaxPercent: 97,
            weeklyMaxPercent: 85,
        });
        expect(parsed['agents.providers'].claude.usageGuard).toEqual({
            fiveHourMaxPercent: null,
            weeklyMaxPercent: 99,
        });
        expect(parsed['agents.providers'].grok.usageGuard).toEqual({
            fiveHourMaxPercent: null,
            weeklyMaxPercent: null,
        });
    });
});
