import type { SessionRecord, TerminalRecord } from '@caxri/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getBootstrap: vi.fn(
        (): { sessions: SessionRecord[]; terminals: TerminalRecord[] } | undefined => undefined,
    ),
    openAgentChatDelegation: vi.fn(),
    openSession: vi.fn(),
    restoreAndOpenSession: vi.fn(),
}));

vi.mock('../../../../../stores/selectors', () => ({ getBootstrap: mocks.getBootstrap }));
vi.mock('../../../../session/session-archive-commands', () => ({
    restoreAndOpenSession: mocks.restoreAndOpenSession,
}));
vi.mock('../../../../session/session-commands', () => ({ openSession: mocks.openSession }));
vi.mock('../../../tasks/agent-chat-task-opener', () => ({
    openAgentChatDelegation: mocks.openAgentChatDelegation,
}));

import {
    besideChatDelegationTerminalId,
    canOpenDelegatedChild,
    openDelegatedChild,
} from '../delegated-child-opener';

const child = (relation: SessionRecord['createdByRelation'], archivedAt?: number) =>
    ({
        id: 's-child',
        createdByRelation: relation,
        primaryAgentTerminalId: 't-agent',
        ...(archivedAt !== undefined && { archivedAt }),
    }) as SessionRecord;
const terminal = (id: string, surface?: 'chat') =>
    ({ id, sessionId: 's-child', ...(surface && { surface }) }) as TerminalRecord;

describe('besideChatDelegationTerminalId', () => {
    it('opens a consult beside the asking Chat through its Primary Agent Chat', () => {
        const terminals = [terminal('t-shell', 'chat'), terminal('t-agent', 'chat')];

        expect(besideChatDelegationTerminalId(child('consult'), terminals)).toBe('t-agent');
    });

    it('opens a Terminal consult as its own Session, since one PTY renders in one place', () => {
        expect(
            besideChatDelegationTerminalId(child('consult'), [terminal('t-agent')]),
        ).toBeUndefined();
    });

    it.each(['delegated', 'handoff', 'independent'] as const)(
        'opens a %s child as its own Session, where its sidebar row also leads',
        (relation) => {
            expect(
                besideChatDelegationTerminalId(child(relation), [terminal('t-agent', 'chat')]),
            ).toBeUndefined();
        },
    );

    it('opens nothing beside for a Session the Workbench no longer lists', () => {
        expect(besideChatDelegationTerminalId(undefined, [])).toBeUndefined();
    });
});

describe('canOpenDelegatedChild', () => {
    it('keeps a failed task that never launched a Terminal closed, since its Session has nothing to show', () => {
        expect(canOpenDelegatedChild({ hasTerminal: false, isFailed: true })).toBe(false);
    });

    it('opens a failed task that did launch, to read what went wrong', () => {
        expect(canOpenDelegatedChild({ hasTerminal: true, isFailed: true })).toBe(true);
    });

    it('opens a task still starting before its Terminal appears', () => {
        expect(canOpenDelegatedChild({ hasTerminal: false, isFailed: false })).toBe(true);
    });
});

describe('openDelegatedChild', () => {
    beforeEach(() => {
        mocks.getBootstrap.mockReset();
        mocks.openAgentChatDelegation.mockClear();
        mocks.openSession.mockClear();
        mocks.restoreAndOpenSession.mockClear();
    });

    it('restores and opens an archived delegated child instead of selecting it directly', () => {
        mocks.getBootstrap.mockReturnValue({
            sessions: [child('delegated', 10)],
            terminals: [terminal('t-agent', 'chat')],
        });

        openDelegatedChild('s-child');

        expect(mocks.restoreAndOpenSession).toHaveBeenCalledExactlyOnceWith('s-child');
        expect(mocks.openSession).not.toHaveBeenCalled();
        expect(mocks.openAgentChatDelegation).not.toHaveBeenCalled();
    });

    it('restores and opens an archived consult child as its own Session instead of the Side View', () => {
        mocks.getBootstrap.mockReturnValue({
            sessions: [child('consult', 10)],
            terminals: [terminal('t-agent', 'chat')],
        });

        openDelegatedChild('s-child');

        expect(mocks.restoreAndOpenSession).toHaveBeenCalledExactlyOnceWith('s-child');
        expect(mocks.openAgentChatDelegation).not.toHaveBeenCalled();
        expect(mocks.openSession).not.toHaveBeenCalled();
    });

    it('opens an active consult child with a Chat terminal in the Side View', () => {
        mocks.getBootstrap.mockReturnValue({
            sessions: [child('consult')],
            terminals: [terminal('t-agent', 'chat')],
        });

        openDelegatedChild('s-child');

        expect(mocks.openAgentChatDelegation).toHaveBeenCalledExactlyOnceWith('t-agent');
        expect(mocks.restoreAndOpenSession).not.toHaveBeenCalled();
        expect(mocks.openSession).not.toHaveBeenCalled();
    });

    it('opens an active delegated child as its own Session', () => {
        mocks.getBootstrap.mockReturnValue({
            sessions: [child('delegated')],
            terminals: [terminal('t-agent', 'chat')],
        });

        openDelegatedChild('s-child');

        expect(mocks.openSession).toHaveBeenCalledExactlyOnceWith('s-child');
        expect(mocks.restoreAndOpenSession).not.toHaveBeenCalled();
        expect(mocks.openAgentChatDelegation).not.toHaveBeenCalled();
    });
});
