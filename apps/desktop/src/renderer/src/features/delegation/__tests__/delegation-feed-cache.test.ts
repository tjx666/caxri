import type { AgentDelegationSession, MethodResult } from '@caxri/protocol';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { caxriQueryKey } from '../../../queries/client';
import {
    cachedHumanControlledSessionKey,
    subscribeDelegationFeedCache,
} from '../delegation-feed-cache';

function feedEntry(
    sessionId: string,
    control: AgentDelegationSession['control'],
): AgentDelegationSession {
    return {
        control,
        createdBySessionId: 'host-1',
        relation: 'delegated',
        sessionId,
    };
}

describe('delegation-feed-cache', () => {
    it('returns a sorted newline key of taken-over delegated Session ids', () => {
        const client = new QueryClient();
        expect(cachedHumanControlledSessionKey(client)).toBe('');

        const data: MethodResult<'agent.delegation.sessions'> = {
            sessions: [
                feedEntry('child-b', 'human'),
                feedEntry('child-agent', 'delegated'),
                feedEntry('child-a', 'human'),
            ],
        };
        client.setQueryData(
            caxriQueryKey('agent.delegation.sessions', { createdBySessionIds: ['host-1'] }),
            data,
        );

        expect(cachedHumanControlledSessionKey(client)).toBe('child-a\nchild-b');
    });

    it('notifies subscribers only for agent.delegation.sessions cache updates', () => {
        const client = new QueryClient();
        const listener = vi.fn();
        const unsubscribe = subscribeDelegationFeedCache(listener, client);

        client.setQueryData(caxriQueryKey('project.list', {}), { projects: [] });
        expect(listener).not.toHaveBeenCalled();

        client.setQueryData(
            caxriQueryKey('agent.delegation.sessions', { createdBySessionIds: ['host-1'] }),
            { sessions: [feedEntry('child-a', 'human')] },
        );
        expect(listener).toHaveBeenCalledTimes(1);

        unsubscribe();
        client.setQueryData(
            caxriQueryKey('agent.delegation.sessions', { createdBySessionIds: ['host-1'] }),
            { sessions: [feedEntry('child-a', 'delegated')] },
        );
        expect(listener).toHaveBeenCalledTimes(1);
    });
});
