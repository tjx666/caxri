import { describe, expect, it } from 'vitest';

import { RECENT_CHATTED_SESSIONS_LIMIT, selectRecentChattedSessions } from '../recent-chatted';

describe('selectRecentChattedSessions', () => {
    it('excludes archived and unchatted Sessions and sorts by lastUserMessageAt descending', () => {
        const sessions = [
            { id: 'unchatted', sessionActivityAt: 999 },
            { id: 'archived', archivedAt: 100, lastUserMessageAt: 900, sessionActivityAt: 900 },
            { id: 'older', lastUserMessageAt: 100, sessionActivityAt: 500 },
            { id: 'newest', lastUserMessageAt: 300, sessionActivityAt: 300 },
            { id: 'middle', lastUserMessageAt: 200, sessionActivityAt: 200 },
        ];

        expect(selectRecentChattedSessions(sessions).map((session) => session.id)).toEqual([
            'newest',
            'middle',
            'older',
        ]);
    });

    it('breaks ties by sessionActivityAt descending and then id ascending', () => {
        const sessions = [
            { id: 'session-b', lastUserMessageAt: 500, sessionActivityAt: 600 },
            { id: 'session-a', lastUserMessageAt: 500, sessionActivityAt: 600 },
            { id: 'session-c', lastUserMessageAt: 500, sessionActivityAt: 700 },
        ];

        expect(selectRecentChattedSessions(sessions).map((session) => session.id)).toEqual([
            'session-c',
            'session-a',
            'session-b',
        ]);
    });

    it('caps the result at RECENT_CHATTED_SESSIONS_LIMIT by default and honors a custom limit', () => {
        const sessions = Array.from({ length: RECENT_CHATTED_SESSIONS_LIMIT + 5 }, (_, index) => ({
            id: `session-${index}`,
            lastUserMessageAt: index + 1,
            sessionActivityAt: index + 1,
        }));

        const defaultResult = selectRecentChattedSessions(sessions);
        expect(defaultResult).toHaveLength(RECENT_CHATTED_SESSIONS_LIMIT);
        expect(defaultResult[0]?.id).toBe(`session-${RECENT_CHATTED_SESSIONS_LIMIT + 4}`);

        expect(selectRecentChattedSessions(sessions, 3).map((session) => session.id)).toEqual([
            `session-${RECENT_CHATTED_SESSIONS_LIMIT + 4}`,
            `session-${RECENT_CHATTED_SESSIONS_LIMIT + 3}`,
            `session-${RECENT_CHATTED_SESSIONS_LIMIT + 2}`,
        ]);
    });
});
