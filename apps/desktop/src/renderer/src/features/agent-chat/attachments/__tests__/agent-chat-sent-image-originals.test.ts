import { afterEach, describe, expect, it } from 'vitest';

import {
    agentChatSentImageOriginal,
    agentChatSentImageOriginalInput,
    cachedAgentChatMessageImages,
    clearAgentChatSentImageOriginals,
    retainAgentChatSentImageOriginals,
} from '../agent-chat-sent-image-originals';

afterEach(() => clearAgentChatSentImageOriginals());

describe('agentChatSentImageOriginal', () => {
    it('returns the original sent behind a thumbnail', () => {
        retainAgentChatSentImageOriginals([
            { mediaType: 'image/png', data: 'AAAA', thumbnail: 'data:image/jpeg;base64,t1' },
        ]);

        expect(agentChatSentImageOriginal('data:image/jpeg;base64,t1')).toBe(
            'data:image/png;base64,AAAA',
        );
        expect(agentChatSentImageOriginalInput('data:image/jpeg;base64,t1')).toEqual({
            mediaType: 'image/png',
            data: 'AAAA',
            thumbnail: 'data:image/jpeg;base64,t1',
        });
        expect(agentChatSentImageOriginal('data:image/jpeg;base64,t2')).toBeUndefined();
        expect(agentChatSentImageOriginalInput('data:image/jpeg;base64,t2')).toBeUndefined();
        expect(agentChatSentImageOriginal(undefined)).toBeUndefined();
        expect(agentChatSentImageOriginalInput(undefined)).toBeUndefined();
    });

    it('resolves all cached message images synchronously and returns undefined when any is missing', () => {
        const first = {
            mediaType: 'image/png' as const,
            data: 'AAAA',
            thumbnail: 'data:image/jpeg;base64,t1',
        };
        const second = {
            mediaType: 'image/webp' as const,
            data: 'BBBB',
            thumbnail: 'data:image/jpeg;base64,t2',
        };
        retainAgentChatSentImageOriginals([first, second]);

        expect(cachedAgentChatMessageImages(undefined)).toEqual([]);
        expect(cachedAgentChatMessageImages([])).toEqual([]);
        expect(
            cachedAgentChatMessageImages([
                { thumbnail: first.thumbnail },
                { thumbnail: second.thumbnail },
            ]),
        ).toEqual([first, second]);
        expect(cachedAgentChatMessageImages([{ thumbnail: first.thumbnail }, {}])).toBeUndefined();
        expect(
            cachedAgentChatMessageImages([{ thumbnail: 'data:image/jpeg;base64,missing' }]),
        ).toBeUndefined();
    });

    it('drops the oldest originals past the retention budget', () => {
        const large = 'A'.repeat(40 * 1024 * 1024);
        retainAgentChatSentImageOriginals([
            { mediaType: 'image/png', data: large, thumbnail: 'first' },
        ]);
        retainAgentChatSentImageOriginals([
            { mediaType: 'image/png', data: large, thumbnail: 'second' },
        ]);

        expect(agentChatSentImageOriginal('first')).toBeUndefined();
        expect(agentChatSentImageOriginal('second')).toBeDefined();
    });
});
