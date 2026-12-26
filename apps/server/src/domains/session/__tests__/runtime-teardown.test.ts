import { describe, expect, it, vi } from 'vitest';

import { createSessionRuntimeForgetter } from '../runtime-teardown';

describe('createSessionRuntimeForgetter', () => {
    it('retires the pull request settlement and Agent Chat state of a deleted Session', () => {
        const forgetSession = vi.fn();
        const forgetChatSession = vi.fn(() => Promise.resolve());
        const forget = createSessionRuntimeForgetter({
            agentChat: { forgetSession: forgetChatSession },
            agentRuntime: {
                automaticNaming: { forgetSession: vi.fn() },
                coordinator: { forgetSession: vi.fn() },
                revokeAutoAllow: vi.fn(),
                sessionRenames: { forgetSession: vi.fn() },
            },
            settlementWiring: { forgetSession },
            terminalRestores: { forget: vi.fn() },
            terminals: { terminateSession: vi.fn() },
            terminalSuspension: { forgetSession: vi.fn() },
            transcripts: { forgetSession: vi.fn() },
        });

        forget('s1');

        expect(forgetSession).toHaveBeenCalledWith('s1');
        expect(forgetChatSession).toHaveBeenCalledWith('s1');
    });
});
