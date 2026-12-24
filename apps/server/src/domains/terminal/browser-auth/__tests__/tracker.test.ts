import type { SessionBrowserAuth } from '@caxri/protocol';
import { DEFAULT_SESSION_TITLE } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { BrowserAuthTracker } from '../tracker';

function createTracker(options?: {
    alive?: Set<number>;
    sessions?: Record<string, { sessionTitle: string; projectTitle: string; provider?: string }>;
}) {
    let now = 1_000;
    const alive = options?.alive ?? new Set<number>([100, 200]);
    const writes: Array<{ level: string; event: string; payload: unknown }> = [];
    const snapshots: Array<ReadonlyMap<string, SessionBrowserAuth>> = [];
    const sessions = options?.sessions ?? {
        'session-1': { sessionTitle: 'Deploy check', projectTitle: 'demo', provider: 'claude' },
        'session-2': { sessionTitle: '  ', projectTitle: 'web', provider: 'codex' },
    };
    const tracker = new BrowserAuthTracker({
        homeDirectory: '/Users/me',
        isAlive: (pid) => alive.has(pid),
        logger: {
            write: (level: string, event: string, payload?: unknown) =>
                writes.push({ level, event, payload }),
        } as never,
        now: () => now,
        onChange: (entries) => snapshots.push(entries),
        resolveSession: (id) => sessions[id],
    });
    return {
        tracker,
        alive,
        writes,
        snapshots,
        advance(ms: number) {
            now += ms;
        },
        latest() {
            return snapshots.at(-1);
        },
    };
}

describe('BrowserAuthTracker', () => {
    it('clears immediately when a blocking requester exits after 2 seconds', () => {
        const harness = createTracker();
        harness.tracker.record({
            sessionId: 'session-1',
            kind: 'login',
            host: 'auth.example.com',
            userCode: 'ABCD-1234',
            command: 'cloudflared access login',
            cwd: '/Users/me/demo',
            pid: 100,
        });
        expect(harness.latest()?.get('session-1')?.isRequesterAlive).toBe(true);
        harness.advance(2_500);
        harness.alive.delete(100);
        harness.tracker.sweep();
        expect(harness.latest()?.size).toBe(0);
        expect(harness.writes.at(-1)).toMatchObject({
            event: 'terminal.browser_auth_resolved',
            payload: { fields: { outcome: 'exited', kind: 'login', attributed: true } },
        });
        // Content-free log invariant.
        const serializedLogs = JSON.stringify(harness.writes);
        for (const forbidden of ['auth.example.com', 'ABCD-1234', 'cloudflared', '/Users/me/demo'])
            expect(serializedLogs).not.toContain(forbidden);
    });

    it('keeps a quick-exit approval marker alive during grace and clears on watched or expiry', () => {
        const harness = createTracker();
        harness.tracker.record({
            sessionId: 'session-1',
            kind: 'approval',
            host: 'admin.example.com',
            command: 'gh auth refresh',
            cwd: '/Users/me/demo',
            pid: 100,
        });
        harness.advance(500);
        harness.alive.delete(100);
        harness.tracker.sweep();
        expect(harness.latest()?.get('session-1')?.isRequesterAlive).toBe(false);

        harness.tracker.clearWatchedSession('session-1');
        expect(harness.latest()?.size).toBe(0);
        expect(harness.writes.at(-1)).toMatchObject({
            event: 'terminal.browser_auth_resolved',
            payload: { fields: { outcome: 'watched' } },
        });

        // Grace expiry path.
        harness.tracker.record({
            sessionId: 'session-2',
            kind: 'open',
            host: 'docs.example.com',
            command: 'open https://docs.example.com',
            cwd: '/Users/me/web',
            pid: 0,
        });
        expect(harness.latest()?.get('session-2')?.sessionTitle).toBe(DEFAULT_SESSION_TITLE);
        expect(harness.latest()?.get('session-2')?.isRequesterAlive).toBe(false);
        harness.advance(120_000);
        harness.tracker.sweep();
        expect(harness.latest()?.size).toBe(0);
        expect(harness.writes.at(-1)).toMatchObject({
            event: 'terminal.browser_auth_resolved',
            payload: { fields: { outcome: 'graceExpired' } },
        });
    });

    it('expires a stuck live requester after maxLifetime and tracks sessions concurrently', () => {
        const onChange = vi.fn<(entries: ReadonlyMap<string, SessionBrowserAuth>) => void>();
        let now = 0;
        const tracker = new BrowserAuthTracker({
            isAlive: () => true,
            logger: { write: vi.fn() } as never,
            now: () => now,
            onChange,
            resolveSession: (id) => ({ sessionTitle: id, projectTitle: 'demo' }),
        });
        tracker.record({
            sessionId: 's1',
            kind: 'login',
            host: 'a.example.com',
            command: 'cli-a',
            cwd: '/tmp',
            pid: 11,
        });
        now = 1_000;
        tracker.record({
            sessionId: 's2',
            kind: 'login',
            host: 'b.example.com',
            command: 'cli-b',
            cwd: '/tmp',
            pid: 22,
        });
        expect(onChange.mock.calls.at(-1)?.[0].size).toBe(2);
        now = 10 * 60_000;
        tracker.sweep();
        expect(onChange.mock.calls.at(-1)?.[0].size).toBe(1);
        expect(onChange.mock.calls.at(-1)?.[0].has('s2')).toBe(true);
        tracker.close();
    });
});
