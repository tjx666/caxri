import { describe, expect, it } from 'vitest';

import { AgentChatLoadTracker } from './use-agent-chat-load-timing';

describe('AgentChatLoadTracker', () => {
    it('measures a cold hydrated snapshot read and reports once', () => {
        const tracker = new AgentChatLoadTracker();

        expect(
            tracker.observe(
                {
                    hasConversation: true,
                    hasSnapshot: false,
                    hydrated: false,
                    isError: false,
                    isLoading: true,
                    isSessionVisible: true,
                    provider: 'antigravity',
                },
                100,
            ),
        ).toBeUndefined();

        const sample = tracker.observe(
            {
                hasConversation: true,
                hasSnapshot: true,
                hydrated: true,
                isError: false,
                isLoading: false,
                isSessionVisible: true,
                provider: 'antigravity',
            },
            145,
        );
        expect(sample).toEqual({
            startedAt: 100,
            readAt: 145,
            skeletonMs: 45,
            provider: 'antigravity',
            hydrated: true,
        });

        expect(
            tracker.observe(
                {
                    hasConversation: true,
                    hasSnapshot: true,
                    hydrated: false,
                    isError: false,
                    isLoading: false,
                    isSessionVisible: true,
                    provider: 'antigravity',
                },
                500,
            ),
        ).toBeUndefined();
    });

    it('tracks skeleton time while an empty starting snapshot waits for replay', () => {
        const tracker = new AgentChatLoadTracker();

        expect(
            tracker.observe(
                {
                    hasConversation: true,
                    hasSnapshot: false,
                    hydrated: false,
                    isError: false,
                    isLoading: true,
                    isSessionVisible: true,
                    provider: 'codex',
                },
                1_000,
            ),
        ).toBeUndefined();
        expect(
            tracker.observe(
                {
                    hasConversation: true,
                    hasSnapshot: true,
                    hydrated: false,
                    isError: false,
                    isLoading: true,
                    isSessionVisible: true,
                    provider: 'codex',
                },
                1_030,
            ),
        ).toBeUndefined();

        expect(
            tracker.observe(
                {
                    hasConversation: true,
                    hasSnapshot: true,
                    hydrated: true,
                    isError: false,
                    isLoading: false,
                    isSessionVisible: true,
                    provider: 'codex',
                },
                2_500,
            ),
        ).toEqual({
            startedAt: 1_000,
            readAt: 1_030,
            skeletonMs: 1_500,
            provider: 'codex',
            hydrated: false,
        });
    });

    it('resets when hidden mid-load so away time is not charged', () => {
        const tracker = new AgentChatLoadTracker();

        tracker.observe(
            {
                hasConversation: true,
                hasSnapshot: false,
                hydrated: false,
                isError: false,
                isLoading: true,
                isSessionVisible: true,
                provider: 'claude',
            },
            100,
        );
        tracker.observe(
            {
                hasConversation: true,
                hasSnapshot: false,
                hydrated: false,
                isError: false,
                isLoading: true,
                isSessionVisible: false,
                provider: 'claude',
            },
            500,
        );

        expect(
            tracker.observe(
                {
                    hasConversation: true,
                    hasSnapshot: true,
                    hydrated: true,
                    isError: false,
                    isLoading: false,
                    isSessionVisible: true,
                    provider: 'claude',
                },
                10_000,
            ),
        ).toEqual({
            startedAt: 10_000,
            readAt: 10_000,
            skeletonMs: 0,
            provider: 'claude',
            hydrated: true,
        });
    });

    it('ignores new chats without an agent session and aborts on load errors', () => {
        const fresh = new AgentChatLoadTracker();
        expect(
            fresh.observe(
                {
                    hasConversation: false,
                    hasSnapshot: true,
                    hydrated: false,
                    isError: false,
                    isLoading: false,
                    isSessionVisible: true,
                    provider: 'codex',
                },
                100,
            ),
        ).toBeUndefined();

        const errored = new AgentChatLoadTracker();
        expect(
            errored.observe(
                {
                    hasConversation: true,
                    hasSnapshot: false,
                    hydrated: false,
                    isError: true,
                    isLoading: false,
                    isSessionVisible: true,
                    provider: undefined,
                },
                100,
            ),
        ).toBeUndefined();
        expect(
            errored.observe(
                {
                    hasConversation: true,
                    hasSnapshot: true,
                    hydrated: true,
                    isError: false,
                    isLoading: false,
                    isSessionVisible: true,
                    provider: undefined,
                },
                200,
            ),
        ).toBeUndefined();
    });
});
