import type { MobileDashboardParameters, MobileDashboardResult } from '@caxri/protocol';
import {
    MOBILE_DASHBOARD_GROUP_PAGE_SIZE,
    MOBILE_DASHBOARD_PAGE_MAX,
    MOBILE_DASHBOARD_SESSIONS_MAX,
} from '@caxri/protocol';

import type { SessionListGroupStates } from '../session-list-groups';
import type { MobileSessionListGroup } from '../session-model';
import { MOBILE_SESSION_LIST_GROUPS, mobileSessionListGroup } from '../session-model';

/**
 * How many rows of each group the list wants loaded, read from how far the reader revealed it. A group left out wants
 * only the first page every read answers.
 */
export type DashboardWants = Partial<Record<MobileSessionListGroup, number>>;

export interface DashboardScope {
    /**
     * The Project filter the Server applies; absent for All.
     */
    projectId?: string;
    wants: DashboardWants;
}

/**
 * What the first (unpaged) read of a Project filter returned for each group: how many rows it held and how many rows
 * the Server holds in total. Used by {@link dashboardWants} so a first read cut short by the reply byte budget still
 * triggers a `page` read on the first reveal, while a group that already holds all its rows (or enough for the reveal)
 * starts no extra read.
 */
export interface DashboardFirstPageBounds {
    held: Record<MobileSessionListGroup, number>;
    totals: MobileDashboardResult['groupTotals'];
}

export const dashboardFirstPageBounds = (
    first: Pick<MobileDashboardResult, 'groupTotals' | 'sessions'>,
): DashboardFirstPageBounds => {
    const held: Record<MobileSessionListGroup, number> = {
        pinned: 0,
        attention: 0,
        working: 0,
        idle: 0,
    };
    for (const session of first.sessions) {
        const group = mobileSessionListGroup(session);
        held[group] = Math.min(held[group] + 1, MOBILE_DASHBOARD_GROUP_PAGE_SIZE);
    }
    return { held, totals: first.groupTotals };
};

export const isSameDashboardFirstPageBounds = (
    left: DashboardFirstPageBounds,
    right: DashboardFirstPageBounds,
): boolean =>
    MOBILE_SESSION_LIST_GROUPS.every(
        (group) =>
            left.held[group] === right.held[group] && left.totals[group] === right.totals[group],
    );

/**
 * The rows each group wants beyond what the first read returned, so a reveal that stays inside rows already held (or
 * inside a group with no unloaded rows on the Server) changes nothing and starts no read. When `firstPage` is absent
 * (before the first read answers for this filter), falls back to `MOBILE_DASHBOARD_GROUP_PAGE_SIZE`.
 */
export const dashboardWants = (
    states: SessionListGroupStates,
    firstPage?: DashboardFirstPageBounds,
): DashboardWants => {
    const wants: DashboardWants = {};
    for (const group of MOBILE_SESSION_LIST_GROUPS) {
        const revealed = states[group]?.revealedCount ?? 0;
        if (!firstPage) {
            if (revealed > MOBILE_DASHBOARD_GROUP_PAGE_SIZE) wants[group] = revealed;
            continue;
        }
        if (Math.min(revealed, firstPage.totals[group]) > firstPage.held[group])
            wants[group] = revealed;
    }
    return wants;
};

/**
 * A stable query key part for a scope, so polling and pushes reuse one query until the filter or a want changes.
 */
export const dashboardScopeKey = (scope: DashboardScope): string =>
    [
        scope.projectId ?? '*',
        ...MOBILE_SESSION_LIST_GROUPS.map((group) => scope.wants[group] ?? 0),
    ].join('|');

/**
 * A read can never need more `page` requests than this: the Server counts at most 4,096 rows and a page answers at
 * least one row or ends the loop.
 */
const MAXIMUM_PAGE_READS = 128;

const firstPageSlice = (initial: MobileDashboardResult): MobileDashboardResult => {
    const counts: Record<MobileSessionListGroup, number> = {
        pinned: 0,
        attention: 0,
        working: 0,
        idle: 0,
    };
    const sessions = initial.sessions.filter((session) => {
        const group = mobileSessionListGroup(session);
        if (counts[group] >= MOBILE_DASHBOARD_GROUP_PAGE_SIZE) return false;
        counts[group] += 1;
        return true;
    });
    return sessions.length === initial.sessions.length
        ? initial
        : { ...initial, sessions, truncated: sessions.length < initial.total };
};

/**
 * Reads the Session home for a scope: asks the Server for every group's wanted prefix in the first request, then issues
 * follow-up `page` reads only when the 48 KiB frame budget cut a group short before reaching its wanted count.
 *
 * `first` is the unpaged first-page slice (at most `MOBILE_DASHBOARD_GROUP_PAGE_SIZE` per group), the compact copy the
 * phone saves for offline use; `merged` holds every row returned across the first read and any continuation pages,
 * without duplicating a Session that changed group between two reads.
 */
export const readDashboardPages = async (
    read: (parameters: MobileDashboardParameters) => Promise<MobileDashboardResult>,
    scope: DashboardScope,
): Promise<{ first: MobileDashboardResult; merged: MobileDashboardResult }> => {
    const filter = scope.projectId === undefined ? {} : { projectId: scope.projectId };
    const hasWants = Object.keys(scope.wants).length > 0;
    const initial = await read(hasWants ? { ...filter, wants: scope.wants } : filter);
    const first = hasWants ? firstPageSlice(initial) : initial;
    const held = new Map<MobileSessionListGroup, number>();
    for (const session of initial.sessions) {
        const group = mobileSessionListGroup(session);
        held.set(group, (held.get(group) ?? 0) + 1);
    }
    const sessions = [...initial.sessions];
    const seen = new Set(sessions.map(({ id }) => id));
    const keep = (rows: MobileDashboardResult['sessions']): void => {
        for (const session of rows)
            if (!seen.has(session.id)) {
                seen.add(session.id);
                sessions.push(session);
            }
    };
    let reads = 0;
    const readGroup = async (group: MobileSessionListGroup): Promise<void> => {
        const wanted = Math.min(scope.wants[group] ?? 0, initial.groupTotals[group]);
        let count = held.get(group) ?? 0;
        while (count < wanted && reads < MAXIMUM_PAGE_READS) {
            reads += 1;
            const remaining = wanted - count;
            // eslint-disable-next-line no-await-in-loop -- each page starts where the previous one ended.
            const page = await read({
                ...filter,
                page: {
                    group,
                    offset: count,
                    ...(remaining > MOBILE_DASHBOARD_PAGE_MAX && {
                        limit: Math.min(remaining, MOBILE_DASHBOARD_SESSIONS_MAX),
                    }),
                },
            });
            if (page.sessions.length === 0) return;
            count += page.sessions.length;
            keep(page.sessions);
        }
    };
    for (const group of MOBILE_SESSION_LIST_GROUPS)
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- groups page one after another so a read stays one frame at a time.
        await readGroup(group); // eslint-disable-line no-await-in-loop -- see above
    return {
        first,
        merged: { ...initial, sessions, truncated: sessions.length < initial.total },
    };
};
