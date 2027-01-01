import type { SessionRecord } from '../domain.js';

/**
 * Maximum number of recently chatted Sessions shown by Desktop and Mobile pickers.
 */
export const RECENT_CHATTED_SESSIONS_LIMIT = 20;

export type RecentChattedSessionCandidate = Pick<
    SessionRecord,
    'archivedAt' | 'id' | 'lastUserMessageAt' | 'sessionActivityAt'
>;

/**
 * Active Sessions the user has sent a message, slash command, or reply in, newest message first. Shared by Desktop's
 * Primary Sidebar history popover and the Server's `mobile.session.recent` projection so both clients show one order.
 */
export function selectRecentChattedSessions<Session extends RecentChattedSessionCandidate>(
    sessions: readonly Session[],
    limit = RECENT_CHATTED_SESSIONS_LIMIT,
): Session[] {
    if (limit <= 0) return [];
    return (
        sessions
            .filter(
                (session): session is Session & { lastUserMessageAt: number } =>
                    session.archivedAt === undefined && session.lastUserMessageAt !== undefined,
            )
            // eslint-disable-next-line unicorn/no-array-sort -- Sorts the fresh filter copy; the mobile Hermes target does not support ES2023 toSorted.
            .sort(
                (left, right) =>
                    right.lastUserMessageAt - left.lastUserMessageAt ||
                    right.sessionActivityAt - left.sessionActivityAt ||
                    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
            )
            .slice(0, limit)
    );
}
