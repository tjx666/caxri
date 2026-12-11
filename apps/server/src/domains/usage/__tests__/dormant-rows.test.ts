import { describe, expect, it } from 'vitest';

import { DORMANT_AFTER_MS, DORMANT_RECHECK_MS, DormantRows } from '../ledger-sync/dormant-rows';

const NOW = Date.parse('2026-03-10T00:00:00.000Z');

function setup() {
    const clock = { now: NOW };
    const dormant = new DormantRows(() => clock.now);
    const row = (overrides: Partial<Parameters<DormantRows['isDormant']>[0]> = {}) => ({
        provider: 'claude' as const,
        agentSessionId: 'a',
        boundAt: 1,
        terminalId: 't',
        cwd: '/p',
        usageJson: '{}',
        // The main file was last written two days before the check.
        sourceFingerprint: `v1|10:${NOW - 2 * DORMANT_AFTER_MS}`,
        ...overrides,
    });
    return { clock, dormant, row };
}

describe('DormantRows', () => {
    it('checks a row never seen by this process', () => {
        const { dormant, row } = setup();
        expect(dormant.isDormant(row())).toBe(false);
    });

    it('skips an unchanged row whose transcript was quiet for a day, until the recheck window ends', () => {
        const { dormant, row, clock } = setup();
        dormant.record(row(), 'unchanged');
        expect(dormant.isDormant(row())).toBe(true);
        clock.now += DORMANT_RECHECK_MS - 1;
        expect(dormant.isDormant(row())).toBe(true);
        clock.now += 1;
        expect(dormant.isDormant(row())).toBe(false);
    });

    it('keeps checking a recently written transcript, which may be a live conversation', () => {
        const { dormant, row } = setup();
        const recent = row({ sourceFingerprint: `v1|10:${NOW - 60_000}` });
        dormant.record(recent, 'unchanged');
        expect(dormant.isDormant(recent)).toBe(false);
    });

    it('skips a row without a transcript until the recheck window ends', () => {
        const { dormant, row, clock } = setup();
        const missing = row({ sourceFingerprint: null, usageJson: null });
        dormant.record(missing, 'unavailable');
        expect(dormant.isDormant(missing)).toBe(true);
        clock.now += DORMANT_RECHECK_MS;
        expect(dormant.isDormant(missing)).toBe(false);
    });

    it('checks again once a scan or invalidation changed the row, or after a scan or failure', () => {
        const { dormant, row } = setup();
        dormant.record(row(), 'unchanged');
        expect(dormant.isDormant(row({ sourceFingerprint: null, usageJson: null }))).toBe(false);
        expect(dormant.isDormant(row({ cwd: '/elsewhere' }))).toBe(false);
        expect(dormant.isDormant(row({ terminalId: 'other' }))).toBe(false);
        dormant.record(row(), 'scanned');
        expect(dormant.isDormant(row())).toBe(false);
        dormant.record(row(), 'unchanged');
        dormant.record(row(), 'failed');
        expect(dormant.isDormant(row())).toBe(false);
    });

    it('treats a clock that moved backward as expired', () => {
        const { dormant, row, clock } = setup();
        dormant.record(row(), 'unchanged');
        clock.now -= 1;
        expect(dormant.isDormant(row())).toBe(false);
    });
});
