import type { AgentDelegationReceipt } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { DelegationCallerWaitCounts } from '../settlement-notice/caller-wait-counts';

function receipt(fields: Partial<AgentDelegationReceipt> = {}): AgentDelegationReceipt {
    return {
        delegationId: 'task',
        projectId: 'project',
        sessionId: 'child',
        provider: 'codex',
        status: 'running',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
        ...fields,
    };
}

describe('DelegationCallerWaitCounts', () => {
    it('counts each waiting caller and announces only Terminals whose count moved', () => {
        let callers = ['host', 'host', 'other'];
        const publish = vi.fn();
        const counts = new DelegationCallerWaitCounts(() => callers, publish);

        counts.refresh();
        expect(counts.count('host')).toBe(2);
        expect(counts.count('other')).toBe(1);
        expect(new Set(publish.mock.calls.flat())).toEqual(new Set(['host', 'other']));
        expect(publish).toHaveBeenCalledTimes(2);

        publish.mockClear();
        callers = ['host', 'host'];
        counts.refresh();
        expect(counts.count('other')).toBeUndefined();
        expect(publish.mock.calls).toEqual([['other']]);

        publish.mockClear();
        counts.refresh();
        expect(publish).not.toHaveBeenCalled();
    });

    it('recounts without announcing after restart recovery', () => {
        const publish = vi.fn();
        const counts = new DelegationCallerWaitCounts(() => ['host'], publish);

        counts.refresh(false);
        expect(counts.count('host')).toBe(1);
        expect(publish).not.toHaveBeenCalled();
    });

    it('adds the waits to the background task count and stays absent at zero', () => {
        const counts = new DelegationCallerWaitCounts(() => ['host'], vi.fn());
        counts.refresh();
        const tasks = new Map([['chat', 2]]);
        const total = counts.addedTo({ count: (terminalId) => tasks.get(terminalId) });

        expect(total.count('host')).toBe(1);
        expect(total.count('chat')).toBe(2);
        expect(total.count('idle')).toBeUndefined();
    });

    it('recounts on a transition of a task with a calling Terminal only', () => {
        let callers: string[] = [];
        const publish = vi.fn();
        const counts = new DelegationCallerWaitCounts(() => callers, publish);

        callers = ['host'];
        counts.receiptChanged(receipt());
        expect(counts.count('host')).toBeUndefined();

        counts.receiptChanged(receipt({ callerTerminalId: 'host' }));
        expect(counts.count('host')).toBe(1);

        callers = [];
        counts.receiptChanged(receipt({ callerTerminalId: 'host', status: 'completed' }));
        expect(counts.count('host')).toBeUndefined();
        expect(publish.mock.calls).toEqual([['host'], ['host']]);
    });
});
