import type { SessionRecord, TerminalRecord } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { translate } from '../../../i18n';
import {
    describePinnedHeading,
    describeProjectSessionCount,
    shouldHeadingHoldSelection,
    summarizeGroupHeadingStatuses,
} from '../project-heading';

function sessionRecord(id: string, overrides: Partial<SessionRecord> = {}): SessionRecord {
    return {
        agentActivityState: 'idle',
        createdAt: 0,
        hasPendingAttention: overrides.hasUnread === true,
        hasUnread: false,
        id,
        projectId: 'project-a',
        sidebarOrder: 0,
        title: id,
        updatedAt: 0,
        ...overrides,
    } as SessionRecord;
}

function terminalRecord(
    id: string,
    sessionId: string,
    overrides: Partial<TerminalRecord> = {},
): TerminalRecord {
    return {
        id,
        sessionId,
        ...overrides,
    } as TerminalRecord;
}

describe('describeProjectSessionCount', () => {
    it('names the count the heading renders as a bare digit', () => {
        expect(describeProjectSessionCount('caxri', 12, undefined, translate)).toBe(
            'caxri (12 Sessions)',
        );
    });

    it('keeps the singular for one Session', () => {
        expect(describeProjectSessionCount('caxri', 1, undefined, translate)).toBe(
            'caxri (1 Session)',
        );
    });

    it('still reports an empty Project, which is the case a collapsed heading cannot show', () => {
        expect(describeProjectSessionCount('caxri', 0, undefined, translate)).toBe(
            'caxri (0 Sessions)',
        );
    });
});

describe('describeProjectSessionCount with an Agent summary', () => {
    it('names running and unread Sessions a collapsed heading only draws', () => {
        expect(
            describeProjectSessionCount('caxri', 4, { attention: 1, running: 2 }, translate),
        ).toBe('caxri (4 Sessions), 2 running, 1 needs attention');
        expect(
            describeProjectSessionCount('caxri', 3, { attention: 3, running: 0 }, translate),
        ).toBe('caxri (3 Sessions), 3 need attention');
    });

    it('adds nothing when no Agent is running or unread', () => {
        expect(
            describeProjectSessionCount('caxri', 2, { attention: 0, running: 0 }, translate),
        ).toBe('caxri (2 Sessions)');
    });

    it('announces when a collapsed Project heading holds the open Session', () => {
        expect(
            describeProjectSessionCount('caxri', 2, { attention: 1, running: 0 }, translate, true),
        ).toBe('caxri (2 Sessions), contains the open Session, 1 needs attention');
        expect(describeProjectSessionCount('caxri', 1, undefined, translate, true)).toBe(
            'caxri (1 Session), contains the open Session',
        );
    });
});

describe('describePinnedHeading', () => {
    it('names the membership without a summary for singular and plural counts', () => {
        expect(describePinnedHeading(1, undefined, translate)).toBe('Pinned, 1 Session');
        expect(describePinnedHeading(2, undefined, translate)).toBe('Pinned, 2 Sessions');
    });

    it('appends running and attention status when the group is collapsed', () => {
        expect(describePinnedHeading(1, { attention: 0, running: 1 }, translate)).toBe(
            'Pinned, 1 Session, 1 running',
        );
        expect(describePinnedHeading(3, { attention: 1, running: 2 }, translate)).toBe(
            'Pinned, 3 Sessions, 2 running, 1 needs attention',
        );
        expect(describePinnedHeading(3, { attention: 2, running: 0 }, translate)).toBe(
            'Pinned, 3 Sessions, 2 need attention',
        );
    });

    it('adds nothing when both summary counts are zero', () => {
        expect(describePinnedHeading(2, { attention: 0, running: 0 }, translate)).toBe(
            'Pinned, 2 Sessions',
        );
    });

    it('announces when the collapsed heading holds the open Session', () => {
        expect(describePinnedHeading(2, { attention: 1, running: 0 }, translate, true)).toBe(
            'Pinned, 2 Sessions, contains the open Session, 1 needs attention',
        );
        expect(describePinnedHeading(1, undefined, translate, true)).toBe(
            'Pinned, 1 Session, contains the open Session',
        );
    });
});

describe('summarizeGroupHeadingStatuses', () => {
    it('resolves each Session primary Agent terminal and excludes detached and background-task rows', () => {
        const runningByTerminal = sessionRecord('compacting', {
            primaryAgentTerminalId: 't-primary',
        });
        const unread = sessionRecord('unread', {
            hasUnread: true,
            lastAttentionKind: 'completed',
        });
        const detached = sessionRecord('detached', {
            agentActivityState: 'running',
            primaryAgentTerminalId: 't-detached',
        });
        const backgroundTasks = sessionRecord('bg-tasks', {
            agentActivityState: 'completed',
            primaryAgentTerminalId: 't-bg',
        });
        const sessions = [runningByTerminal, unread, detached, backgroundTasks];
        const terminals = [
            terminalRecord('t-other', 'compacting'),
            terminalRecord('t-primary', 'compacting', { agentOperation: 'compacting' }),
            terminalRecord('t-detached', 'detached', { lastProcessState: 'detached' }),
            terminalRecord('t-bg', 'bg-tasks', { backgroundTaskCount: 2 }),
        ];

        expect(summarizeGroupHeadingStatuses(sessions, sessions, terminals, translate)).toEqual({
            attention: 1,
            running: 1,
        });
    });

    it('folds nested delegated Sessions by their nested row rules', () => {
        const pinnedHost = sessionRecord('pinned-host', { agentActivityState: 'idle' });
        const nestedRunning = sessionRecord('nested-running', { agentActivityState: 'running' });
        const nestedCompleted = sessionRecord('nested-completed', {
            agentActivityState: 'completed',
            hasUnread: true,
            lastAttentionKind: 'completed',
        });
        const nestedWaiting = sessionRecord('nested-waiting', {
            agentActivityState: 'waiting',
            hasUnread: true,
            lastAttentionKind: 'waiting',
        });
        const nestedFailed = sessionRecord('nested-failed', {
            agentActivityState: 'failed',
            hasUnread: true,
            lastAttentionKind: 'failed',
        });

        expect(
            summarizeGroupHeadingStatuses(
                [pinnedHost, nestedRunning, nestedCompleted, nestedWaiting, nestedFailed],
                [pinnedHost],
                [],
                translate,
            ),
        ).toEqual({
            attention: 2,
            running: 1,
        });
    });

    it('counts nested Sessions with a pending approval request in collapsed heading attention', () => {
        const pinnedHost = sessionRecord('pinned-host', { agentActivityState: 'idle' });
        const nestedApproval = sessionRecord('nested-approval', { agentActivityState: 'idle' });
        expect(
            summarizeGroupHeadingStatuses(
                [pinnedHost, nestedApproval],
                [pinnedHost],
                [],
                translate,
                new Set(['nested-approval']),
            ),
        ).toEqual({
            attention: 1,
            running: 0,
        });
    });
});

describe('shouldHeadingHoldSelection', () => {
    const sessions = [{ id: 'a' }, { id: 'b' }];

    it('marks a collapsed Project or Pinned heading that hides the selected Session', () => {
        expect(shouldHeadingHoldSelection(false, sessions, 'b')).toBe(true);
        expect(
            shouldHeadingHoldSelection(false, [{ id: 'pinned' }, { id: 'nested' }], 'nested'),
        ).toBe(true);
    });

    it('leaves the fill to the Session row once the group expands', () => {
        expect(shouldHeadingHoldSelection(true, sessions, 'b')).toBe(false);
        expect(shouldHeadingHoldSelection(true, [{ id: 'pinned' }], 'pinned')).toBe(false);
    });

    it('ignores a collapsed heading that does not hold the selection', () => {
        expect(shouldHeadingHoldSelection(false, sessions, 'pinned')).toBe(false);
        expect(shouldHeadingHoldSelection(false, sessions, undefined)).toBe(false);
    });
});
