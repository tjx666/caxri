import type { SessionActivityReason } from '@caxri/protocol';
import type Database from 'better-sqlite3';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';

import type { CaxriDrizzleDatabase } from '../connection';
import * as schema from '../schema';
import { sessions } from '../schema';

/**
 * Advances `lastVisitedAt` monotonically so sub-millisecond MRU switches never fall back to creation time or UUID order
 * after an optimistic Renderer switch settles, returning the stored timestamp when the row exists.
 */
export function touchSessionLastOpened(
    database: CaxriDrizzleDatabase,
    id: string,
    now = Date.now(),
): number | undefined {
    const lastVisitedAt = sql<number>`MAX(${now}, COALESCE((SELECT MAX(${sessions.lastVisitedAt}) + 1 FROM ${sessions}), ${now}))`;
    return database
        .update(sessions)
        .set({ lastVisitedAt })
        .where(eq(sessions.id, id))
        .returning({ lastVisitedAt: sessions.lastVisitedAt })
        .all()
        .at(0)?.lastVisitedAt;
}

/**
 * Advances `lastUserMessageAt` monotonically so rapid consecutive submissions across Desktop and Mobile always yield
 * one deterministic newest-first order, returning the stored timestamp when the row exists.
 */
export function touchSessionUserMessage(
    connection: Database.Database,
    id: string,
    now = Date.now(),
): number | undefined {
    const database = drizzle(connection, { schema });
    const lastUserMessageAt = sql<number>`MAX(${now}, COALESCE((SELECT MAX(${sessions.lastUserMessageAt}) + 1 FROM ${sessions}), ${now}))`;
    return (
        database
            .update(sessions)
            .set({ lastUserMessageAt })
            .where(eq(sessions.id, id))
            .returning({ lastUserMessageAt: sessions.lastUserMessageAt })
            .all()
            .at(0)?.lastUserMessageAt ?? undefined
    );
}

/**
 * A position below every row the table currently holds. A global lower bound also precedes every row in the owning
 * Project, without moving any other Project's rows. It is re-read by each statement that uses it, so consecutive
 * promotions keep stepping further down.
 */
export function sidebarTopOrder() {
    return sql<number>`COALESCE((SELECT MIN(${sessions.sidebarOrder}) - 1 FROM ${sessions}), 0)`;
}

/**
 * The activity reasons that start a turn and so also stamp `turn_started_at`, the clock Running orders by. Raising or
 * ending attention moves only the activity clock.
 */
const TURN_START_REASONS: ReadonlySet<SessionActivityReason> = new Set([
    'agent_started',
    'user_submission',
]);

/**
 * Writes activity and its sidebar promotion atomically. Dragging only writes sidebarOrder and leaves this clock intact.
 */
export function sessionActivityUpdate(reason: SessionActivityReason, now = Date.now()) {
    const sessionActivityAt = sql<number>`MAX(${now}, COALESCE((SELECT MAX(${sessions.sessionActivityAt}) + 1 FROM ${sessions}), ${now}))`;
    const lastUserMessageAt =
        reason === 'user_submission'
            ? sql<number>`MAX(${now}, COALESCE((SELECT MAX(${sessions.lastUserMessageAt}) + 1 FROM ${sessions}), ${now}))`
            : undefined;
    return {
        sessionActivityAt,
        sessionActivityReason: reason,
        sidebarOrder: sidebarTopOrder(),
        ...(TURN_START_REASONS.has(reason) && { turnStartedAt: sessionActivityAt }),
        ...(lastUserMessageAt !== undefined && { lastUserMessageAt }),
    };
}
