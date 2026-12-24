import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import process from 'node:process';

import type { SessionBrowserAuth, SessionBrowserAuthKind } from '@caxri/protocol';
import { DEFAULT_SESSION_TITLE } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';

import { redactDisplayCommand, shortenCwd } from './classify';

const LIVENESS_INTERVAL_MS = 1_000;
/**
 * A requester that survives at least this long before exiting is treated as a blocking OAuth CLI whose exit means
 * authentication completed or was cancelled, so its marker clears right away.
 */
const BLOCKING_EXIT_MIN_AGE_MS = 2_000;
/**
 * A requester that exits faster than {@link BLOCKING_EXIT_MIN_AGE_MS} (such as a fire-and-forget approval page opener)
 * keeps its sidebar marker briefly so the user can still trace it when returning to Caxri.
 */
const POST_EXIT_GRACE_MS = 120_000;
const MAX_LIFETIME_MS = 10 * 60_000;

export interface BrowserAuthRecordInput {
    sessionId: string;
    kind: SessionBrowserAuthKind;
    host: string;
    userCode?: string;
    command: string;
    cwd: string;
    provider?: string;
    pid: number;
}

interface BrowserAuthSessionMetadata {
    sessionTitle: string;
    projectTitle: string;
    provider?: string;
}

interface TrackedBrowserAuth {
    entry: SessionBrowserAuth;
    graceUntil?: number;
}

type ResolveOutcome = 'exited' | 'expired' | 'graceExpired' | 'replaced' | 'watched';

interface BrowserAuthTrackerOptions {
    blockingExitMinAgeMs?: number;
    homeDirectory?: string;
    isAlive?: (pid: number) => boolean;
    livenessIntervalMs?: number;
    logger: StructuredLogger;
    maxLifetimeMs?: number;
    now?: () => number;
    onChange: (entries: ReadonlyMap<string, SessionBrowserAuth>) => void;
    postExitGraceMs?: number;
    resolveSession: (sessionId: string) => BrowserAuthSessionMetadata | undefined;
}

function isProcessAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

/**
 * Tracks recent external browser opens per Session so the floating HUD and Primary Sidebar can attribute logins and
 * approval pages without blocking them. Content-free logging only: `host`, `userCode`, `command`, and `cwd` never reach
 * a log record.
 */
export class BrowserAuthTracker {
    private readonly active = new Map<string, TrackedBrowserAuth>();
    private livenessTimer?: ReturnType<typeof setInterval>;

    constructor(private readonly options: BrowserAuthTrackerOptions) {}

    private now(): number {
        return (this.options.now ?? Date.now)();
    }

    private isAlive(pid: number): boolean {
        return (this.options.isAlive ?? isProcessAlive)(pid);
    }

    private homeDirectory(): string {
        return this.options.homeDirectory ?? homedir();
    }

    private publish(): void {
        const snapshot = new Map<string, SessionBrowserAuth>();
        for (const [sessionId, tracked] of this.active) snapshot.set(sessionId, tracked.entry);
        this.options.onChange(snapshot);
    }

    private ensureTimer(): void {
        if (this.livenessTimer) return;
        const interval = this.options.livenessIntervalMs ?? LIVENESS_INTERVAL_MS;
        this.livenessTimer = setInterval(() => this.sweep(), interval);
        this.livenessTimer.unref();
    }

    private stopTimerIfIdle(): void {
        if (this.active.size > 0 || !this.livenessTimer) return;
        clearInterval(this.livenessTimer);
        this.livenessTimer = undefined;
    }

    private remove(sessionId: string, outcome: ResolveOutcome, now: number): boolean {
        const tracked = this.active.get(sessionId);
        if (!tracked) return false;
        this.active.delete(sessionId);
        this.options.logger.write('info', logEventCatalog.terminal.browserAuthResolved, {
            durationMs: Math.max(0, now - tracked.entry.since),
            fields: {
                attributed: true,
                kind: tracked.entry.kind,
                outcome,
            },
        });
        this.stopTimerIfIdle();
        return true;
    }

    /**
     * Records a newly attributed browser open for `input.sessionId`. Replaces any older entry on the same Session.
     */
    record(input: BrowserAuthRecordInput): void {
        const now = this.now();
        const metadata = this.options.resolveSession(input.sessionId);
        if (!metadata) return;
        const home = this.homeDirectory();
        const inputProvider = input.provider?.trim();
        const provider =
            inputProvider !== undefined && inputProvider.length > 0
                ? inputProvider
                : metadata.provider;
        const hasLivePid = input.pid > 1 && this.isAlive(input.pid);
        const postExitGraceMs = this.options.postExitGraceMs ?? POST_EXIT_GRACE_MS;
        if (this.active.has(input.sessionId)) this.remove(input.sessionId, 'replaced', now);
        const entry: SessionBrowserAuth = {
            id: randomUUID(),
            kind: input.kind,
            host: input.host,
            ...(input.userCode && { userCode: input.userCode }),
            command: redactDisplayCommand(input.command, home),
            cwd: shortenCwd(input.cwd, home),
            sessionTitle: metadata.sessionTitle.trim() || DEFAULT_SESSION_TITLE,
            projectTitle: metadata.projectTitle.trim(),
            ...(provider && { provider }),
            pid: Math.max(input.pid, 0),
            isRequesterAlive: hasLivePid,
            since: now,
        };
        this.active.set(input.sessionId, {
            entry,
            ...(!hasLivePid && { graceUntil: now + postExitGraceMs }),
        });
        this.options.logger.write('info', logEventCatalog.terminal.browserAuthShown, {
            fields: {
                attributed: true,
                hasUserCode: Boolean(input.userCode),
                kind: input.kind,
                provider: provider ?? null,
            },
        });
        this.ensureTimer();
        this.publish();
    }

    /**
     * Clears a Session's marker once the user views it if its short-lived requester has already exited.
     */
    clearWatchedSession(sessionId: string): void {
        const tracked = this.active.get(sessionId);
        if (!tracked || tracked.entry.isRequesterAlive) return;
        if (this.remove(sessionId, 'watched', this.now())) this.publish();
    }

    /**
     * Polls tracked requester PIDs and enforces exit, grace, and maximum-lifetime expiry rules.
     */
    sweep(): void {
        const now = this.now();
        const blockingExitMinAgeMs = this.options.blockingExitMinAgeMs ?? BLOCKING_EXIT_MIN_AGE_MS;
        const postExitGraceMs = this.options.postExitGraceMs ?? POST_EXIT_GRACE_MS;
        const maxLifetimeMs = this.options.maxLifetimeMs ?? MAX_LIFETIME_MS;
        let isChanged = false;
        for (const [sessionId, tracked] of this.active) {
            if (now - tracked.entry.since >= maxLifetimeMs) {
                isChanged = this.remove(sessionId, 'expired', now) || isChanged;
                continue;
            }
            if (tracked.entry.isRequesterAlive) {
                if (tracked.entry.pid > 1 && this.isAlive(tracked.entry.pid)) continue;
                if (now - tracked.entry.since >= blockingExitMinAgeMs) {
                    isChanged = this.remove(sessionId, 'exited', now) || isChanged;
                } else {
                    tracked.entry = { ...tracked.entry, isRequesterAlive: false };
                    tracked.graceUntil = now + postExitGraceMs;
                    isChanged = true;
                }
                continue;
            }
            if (tracked.graceUntil !== undefined && now >= tracked.graceUntil)
                isChanged = this.remove(sessionId, 'graceExpired', now) || isChanged;
        }
        if (isChanged) this.publish();
    }

    close(): void {
        clearInterval(this.livenessTimer);
        this.livenessTimer = undefined;
        this.active.clear();
    }
}
