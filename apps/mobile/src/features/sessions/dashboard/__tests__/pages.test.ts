import type { MobileDashboardParameters, MobileDashboardResult } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import {
    dashboardFirstPageBounds,
    dashboardScopeKey,
    dashboardWants,
    isSameDashboardFirstPageBounds,
    readDashboardPages,
} from '../pages';

type Row = MobileDashboardResult['sessions'][number];

const row = (id: string, status: 'needs-attention' | 'idle'): Row =>
    ({ hasPendingAttention: status === 'needs-attention', id }) as unknown as Row;

/**
 * A fake Server holding `attention` and `idle` rows. By default it honors `wants` and `page.limit` like the current
 * `buildMobileDashboard`; `firstReadCapPerGroup` simulates the 48 KiB reply budget cutting the first read short (or an
 * older Server answering 15 rows per group) so continuation `page` reads take over.
 */
const fakeServer = (
    counts: { attention: number; idle: number },
    options: { firstReadCapPerGroup?: number; pageCap?: number } = {},
) => {
    const groups = {
        attention: Array.from({ length: counts.attention }, (_, index) =>
            row(`attention-${index}`, 'needs-attention'),
        ),
        idle: Array.from({ length: counts.idle }, (_, index) => row(`idle-${index}`, 'idle')),
    };
    const reads: MobileDashboardParameters[] = [];
    const read = (parameters: MobileDashboardParameters): Promise<MobileDashboardResult> => {
        reads.push(parameters);
        const page = parameters?.page;
        let sessions: Row[];
        if (page) {
            const limit = Math.min(page.limit ?? 50, options.pageCap ?? 512);
            sessions = (
                page.group === 'attention' || page.group === 'idle' ? groups[page.group] : []
            ).slice(page.offset, page.offset + limit);
        } else {
            const cap = options.firstReadCapPerGroup ?? 512;
            const attentionLimit = Math.min(cap, Math.max(15, parameters?.wants?.attention ?? 0));
            const idleLimit = Math.min(cap, Math.max(15, parameters?.wants?.idle ?? 0));
            sessions = [
                ...groups.attention.slice(0, attentionLimit),
                ...groups.idle.slice(0, idleLimit),
            ];
        }
        return Promise.resolve({
            deviceRole: 'full',
            groupTotals: { pinned: 0, attention: counts.attention, working: 0, idle: counts.idle },
            hostDisplayName: 'Host',
            projects: [],
            sessions,
            total: counts.attention + counts.idle,
            truncated: sessions.length < counts.attention + counts.idle,
        } as unknown as MobileDashboardResult);
    };
    return { read, reads };
};

describe('readDashboardPages', () => {
    it('answers the first read alone while no group wants more', async () => {
        const server = fakeServer({ attention: 70, idle: 1 });
        const { merged } = await readDashboardPages(server.read, { wants: {} });
        expect(server.reads).toEqual([{}]);
        expect(merged.sessions).toHaveLength(16);
        expect(merged.truncated).toBe(true);
        expect(merged.sessions.map(({ id }) => id)).toContain('idle-0');
    });

    it('packs every revealed group into one request when the first reply fits and keeps first-page bounds capped at 15', async () => {
        const server = fakeServer({ attention: 70, idle: 30 });
        const { first, merged } = await readDashboardPages(server.read, {
            projectId: 'p',
            wants: { attention: 70, idle: 25 },
        });
        expect(server.reads).toEqual([{ projectId: 'p', wants: { attention: 70, idle: 25 } }]);
        expect(merged.sessions).toHaveLength(95);
        expect(merged.truncated).toBe(true);
        expect(first.sessions).toHaveLength(30);
        const bounds = dashboardFirstPageBounds(first);
        expect(bounds.held).toEqual({ pinned: 0, attention: 15, working: 0, idle: 15 });
        expect(
            dashboardWants(
                { attention: { revealedCount: 70 }, idle: { revealedCount: 25 } },
                bounds,
            ),
        ).toEqual({
            attention: 70,
            idle: 25,
        });
    });

    it('pages a group from the rows it holds up to what it wants when the first reply is byte-capped', async () => {
        const server = fakeServer(
            { attention: 70, idle: 3 },
            { firstReadCapPerGroup: 15, pageCap: 50 },
        );
        const { first, merged } = await readDashboardPages(server.read, {
            projectId: 'p',
            wants: { attention: 200, idle: 25 },
        });
        expect(server.reads).toEqual([
            { projectId: 'p', wants: { attention: 200, idle: 25 } },
            { projectId: 'p', page: { group: 'attention', offset: 15, limit: 55 } },
            { projectId: 'p', page: { group: 'attention', offset: 65 } },
        ]);
        expect(merged.sessions).toHaveLength(73);
        expect(merged.truncated).toBe(false);
        expect(first.sessions).toHaveLength(18);
    });

    it('keeps one copy of a Session two reads both answered', async () => {
        const base = fakeServer({ attention: 20, idle: 0 }, { firstReadCapPerGroup: 15 });
        const read = async (parameters: MobileDashboardParameters) => {
            const result = await base.read(parameters);
            // The page repeats a row the first read held, as when a Session changed place between the two reads.
            return parameters?.page
                ? {
                      ...result,
                      sessions: [row('attention-0', 'needs-attention'), ...result.sessions],
                  }
                : result;
        };
        const { merged } = await readDashboardPages(read, { wants: { attention: 25 } });
        expect(
            merged.sessions.map(({ id }) => id).filter((id) => id === 'attention-0'),
        ).toHaveLength(1);
        expect(merged.sessions).toHaveLength(20);
    });

    it('stops at a page that answers nothing', async () => {
        const server = fakeServer({ attention: 15, idle: 0 }, { firstReadCapPerGroup: 15 });
        const read = async (parameters: MobileDashboardParameters) => {
            const result = await server.read(parameters);
            return parameters?.page
                ? result
                : { ...result, groupTotals: { ...result.groupTotals, attention: 40 } };
        };
        await readDashboardPages(read, { wants: { attention: 40 } });
        expect(server.reads).toHaveLength(2);
    });
});

describe('dashboardWants', () => {
    it('wants only groups revealed past the first page when first-page bounds are unknown', () => {
        expect(
            dashboardWants({
                attention: { revealedCount: 25 },
                idle: { revealedCount: 15 },
                working: { isCollapsed: true },
            }),
        ).toEqual({ attention: 25 });
    });

    it('requests pages on the first reveal when the first read was truncated below a full page', () => {
        const bounds = {
            held: { pinned: 0, attention: 1, working: 2, idle: 2 },
            totals: { pinned: 0, attention: 20, working: 2, idle: 30 },
        };
        expect(
            dashboardWants(
                {
                    attention: { revealedCount: 11 },
                    idle: { revealedCount: 12 },
                    working: { revealedCount: 12 },
                },
                bounds,
            ),
        ).toEqual({ attention: 11, idle: 12 });
    });

    it('skips extra reads when the first page already holds every row or covers the reveal', () => {
        const bounds = {
            held: { pinned: 0, attention: 8, working: 0, idle: 15 },
            totals: { pinned: 0, attention: 8, working: 0, idle: 30 },
        };
        expect(
            dashboardWants(
                {
                    attention: { revealedCount: 15 },
                    idle: { revealedCount: 15 },
                },
                bounds,
            ),
        ).toEqual({});
        expect(dashboardWants({ idle: { revealedCount: 25 } }, bounds)).toEqual({ idle: 25 });
    });

    it('computes and compares first-page bounds from a first dashboard read', () => {
        const bounds = dashboardFirstPageBounds({
            groupTotals: { pinned: 0, attention: 20, working: 0, idle: 30 },
            sessions: [row('a-0', 'needs-attention'), row('i-0', 'idle'), row('i-1', 'idle')],
        });
        expect(bounds).toEqual({
            held: { pinned: 0, attention: 1, working: 0, idle: 2 },
            totals: { pinned: 0, attention: 20, working: 0, idle: 30 },
        });
        expect(isSameDashboardFirstPageBounds(bounds, { ...bounds })).toBe(true);
        expect(
            isSameDashboardFirstPageBounds(bounds, {
                ...bounds,
                held: { ...bounds.held, idle: 3 },
            }),
        ).toBe(false);
    });
});

describe('dashboardScopeKey', () => {
    it('changes with the filter or a want and nothing else', () => {
        expect(dashboardScopeKey({ wants: {} })).toBe('*|0|0|0|0');
        expect(dashboardScopeKey({ projectId: 'p', wants: { idle: 25 } })).toBe('p|0|0|0|25');
    });
});
