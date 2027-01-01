import { describe, expect, it } from 'vitest';

import type { MobileSession, MobileSessionItem } from '../../session-model';
import { toMobileSessionItem } from '../../session-model';
import { resolveRecentChattedView } from '../model';

const makeSession = (overrides: Partial<MobileSession> & { id: string }): MobileSession => ({
    agentActivityState: 'idle',
    attentionGeneration: 0,
    hasPendingAttention: false,
    hasUnread: false,
    lastVisitedAt: 100,
    projectId: 'project-1',
    projectTitle: 'Project One',
    sessionActivityAt: 100,
    title: overrides.id,
    ...overrides,
});

describe('resolveRecentChattedView', () => {
    it('projects live Server sessions in their returned order', () => {
        const view = resolveRecentChattedView({
            cachedEntries: [],
            fetchStatus: 'idle',
            isConnected: true,
            isError: false,
            now: 1_000,
            serverSessions: [
                makeSession({ id: 'first', lastUserMessageAt: 900 }),
                makeSession({ id: 'second', lastUserMessageAt: 800, projectTitle: 'Project Two' }),
            ],
        });

        expect(view.kind).toBe('ready');
        expect(view.isSaved).toBe(false);
        expect(view.sessions.map((session) => session.id)).toEqual(['first', 'second']);
    });

    it('returns empty when live Server sessions are empty even if cached entries exist', () => {
        const cached: MobileSessionItem[] = [
            toMobileSessionItem(makeSession({ id: 'stale', lastUserMessageAt: 500 })),
        ];
        const view = resolveRecentChattedView({
            cachedEntries: cached,
            fetchStatus: 'idle',
            isConnected: true,
            isError: false,
            now: 1_000,
            serverSessions: [],
        });

        expect(view).toEqual({ isSaved: false, kind: 'empty', sessions: [] });
    });

    it('falls back to locally cached recently chatted Sessions while offline instead of showing stale query data as live', () => {
        const cached: MobileSessionItem[] = [
            toMobileSessionItem(makeSession({ id: 'unchatted', sessionActivityAt: 999 })),
            toMobileSessionItem(makeSession({ id: 'older', lastUserMessageAt: 200 })),
            toMobileSessionItem(makeSession({ id: 'newer', lastUserMessageAt: 700 })),
        ];
        const view = resolveRecentChattedView({
            cachedEntries: cached,
            fetchStatus: 'idle',
            isConnected: false,
            isError: false,
            now: 1_000,
            serverSessions: [makeSession({ id: 'stale-live', lastUserMessageAt: 950 })],
        });

        expect(view.kind).toBe('ready');
        expect(view.isSaved).toBe(true);
        expect(view.sessions.map((session) => session.id)).toEqual(['newer', 'older']);
    });

    it('surfaces the retryable error state even when stale query data remains cached', () => {
        const view = resolveRecentChattedView({
            cachedEntries: [],
            fetchStatus: 'idle',
            isConnected: true,
            isError: true,
            now: 1_000,
            serverSessions: [makeSession({ id: 'stale-live', lastUserMessageAt: 950 })],
        });

        expect(view).toEqual({ isSaved: false, kind: 'error', sessions: [] });
    });

    it('reports offline, loading, and error when no live or cached chatted Sessions are available', () => {
        expect(
            resolveRecentChattedView({
                cachedEntries: [],
                fetchStatus: 'idle',
                isConnected: false,
                isError: false,
                now: 1_000,
            }).kind,
        ).toBe('offline');

        expect(
            resolveRecentChattedView({
                cachedEntries: [],
                fetchStatus: 'fetching',
                isConnected: true,
                isError: false,
                now: 1_000,
            }).kind,
        ).toBe('loading');

        expect(
            resolveRecentChattedView({
                cachedEntries: [],
                fetchStatus: 'idle',
                isConnected: true,
                isError: true,
                now: 1_000,
            }).kind,
        ).toBe('error');
    });
});
