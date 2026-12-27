import { describe, expect, it } from 'vitest';

import {
    resolveAgentChatMessageText,
    shouldSnapPacedText,
} from '../hooks/use-agent-chat-paced-text';

describe('shouldSnapPacedText', () => {
    it('paces normally while visible and streaming', () => {
        expect(
            shouldSnapPacedText({
                isStreaming: true,
                previousVisibilityGeneration: 2,
                visibilityGeneration: 2,
            }),
        ).toBe(false);
    });

    it('snaps immediately on visibility return or once streaming finishes', () => {
        expect(
            shouldSnapPacedText({
                isStreaming: true,
                previousVisibilityGeneration: 1,
                visibilityGeneration: 2,
            }),
        ).toBe(true);
        expect(
            shouldSnapPacedText({
                isStreaming: false,
                previousVisibilityGeneration: 2,
                visibilityGeneration: 2,
            }),
        ).toBe(true);
    });
});

describe('resolveAgentChatMessageText', () => {
    it('prevents a stale deferred string from flashing behind the visibility catch-up floor', () => {
        expect(
            resolveAgentChatMessageText({
                catchUpFloorText: 'hello world',
                deferredText: 'hello',
                isStreaming: true,
                pacedText: 'hello world!',
            }),
        ).toBe('hello world!');
    });

    it('uses deferredText once it catches up to or extends the floor, or when no floor is set', () => {
        expect(
            resolveAgentChatMessageText({
                catchUpFloorText: 'hello world',
                deferredText: 'hello world',
                isStreaming: true,
                pacedText: 'hello world!',
            }),
        ).toBe('hello world');
        expect(
            resolveAgentChatMessageText({
                catchUpFloorText: 'hello world',
                deferredText: 'hello world more',
                isStreaming: true,
                pacedText: 'hello world more',
            }),
        ).toBe('hello world more');
        expect(
            resolveAgentChatMessageText({
                catchUpFloorText: undefined,
                deferredText: 'hello',
                isStreaming: true,
                pacedText: 'hello world',
            }),
        ).toBe('hello');
    });

    it('snaps directly to pacedText once streaming ends or when text was rewritten while hidden', () => {
        expect(
            resolveAgentChatMessageText({
                catchUpFloorText: undefined,
                deferredText: 'partial',
                isStreaming: false,
                pacedText: 'complete reply',
            }),
        ).toBe('complete reply');
        expect(
            resolveAgentChatMessageText({
                catchUpFloorText: 'rewritten',
                deferredText: 'old prefix',
                isStreaming: true,
                pacedText: 'rewritten!',
            }),
        ).toBe('rewritten!');
    });
});
