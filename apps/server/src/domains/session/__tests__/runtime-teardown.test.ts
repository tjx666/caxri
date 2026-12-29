import { describe, expect, it, vi } from 'vitest';

import { createSessionRuntimeForgetter } from '../runtime-teardown';

describe('createSessionRuntimeForgetter', () => {
    it('retires the pull request settlement, review comments, and Agent Chat state of a deleted Session', () => {
        const forgetSession = vi.fn();
        const forgetChatSession = vi.fn(() => Promise.resolve());
        const forgetReviewSessions = vi.fn();
        const forget = createSessionRuntimeForgetter({
            agentChat: { forgetSession: forgetChatSession },
            agentRuntime: {
                automaticNaming: { forgetSession: vi.fn() },
                coordinator: { forgetSession: vi.fn() },
                revokeAutoAllow: vi.fn(),
                sessionRenames: { forgetSession: vi.fn() },
            },
            reviewComments: { forgetSessions: forgetReviewSessions },
            settlementWiring: { forgetSession },
            terminalRestores: { forget: vi.fn() },
            terminals: { terminateSession: vi.fn() },
            terminalSuspension: { forgetSession: vi.fn() },
            transcripts: { forgetSession: vi.fn() },
        });

        forget('s1');

        expect(forgetSession).toHaveBeenCalledWith('s1');
        expect(forgetReviewSessions).toHaveBeenCalledWith(['s1']);
        expect(forgetChatSession).toHaveBeenCalledWith('s1');
    });
});
