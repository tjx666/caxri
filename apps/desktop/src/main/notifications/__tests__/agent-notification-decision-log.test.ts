import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: { getFocusedWindow: () => null } }));

import { DecisionLog } from '../agent-notification-runtime';
import type { AgentNotificationDecision } from '../agent-notifications';

function decision(outcome: AgentNotificationDecision['outcome']): AgentNotificationDecision {
    return { attentionGeneration: 1, attentionKind: 'completed', outcome, sessionId: 'session-a' };
}

describe('DecisionLog', () => {
    it('counts routine outcomes instead of writing a record each', () => {
        let now = 0;
        const log = new DecisionLog(60_000, () => now);
        for (const outcome of ['appFocused', 'appFocused', 'belowThreshold', 'visible'] as const) {
            expect(log.record(decision(outcome))).toEqual([]);
            now += 1_000;
        }
        expect(log.flush()?.fields).toEqual({
            outcome: 'routineWindow',
            countAppFocused: 2,
            countBelowThreshold: 1,
            countVisible: 1,
        });
        expect(log.flush()).toBeUndefined();
    });

    it('keeps delivered notifications and gates that explain a missing one', () => {
        const log = new DecisionLog();
        for (const outcome of ['shown', 'disabled', 'noProvider', 'settingsStale'] as const) {
            const [record] = log.record(decision(outcome));
            expect(record.fields).toMatchObject({ outcome, sessionId: 'session-a' });
        }
    });

    it('writes the window aggregate when the first decision after it elapsed arrives', () => {
        let now = 0;
        const log = new DecisionLog(60_000, () => now);
        log.record(decision('appFocused'));
        now += 60_000;
        const records = log.record(decision('shown'));
        expect(records.map((record) => record.fields.outcome)).toEqual(['routineWindow', 'shown']);
        expect(records[0]?.fields).toMatchObject({ countAppFocused: 1 });
    });
});
