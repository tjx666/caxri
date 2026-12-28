import { Buffer } from 'node:buffer';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, rm } from 'node:fs/promises';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import process from 'node:process';

import type { ProcessTable, StructuredLogger } from '@caxri/system';
import {
    defaultUnixSocketDirectory,
    ensureUnixSocketDirectory,
    errorLogFields,
    logEventCatalog,
    sampleProcessTable,
    unixSocketPath,
} from '@caxri/system';

import { findOwningRoot } from '../keychain-prompt-log';
import { classifyBrowserOpenUrl } from './classify';
import type { BrowserOpenEnvironmentContext, BrowserOpenShimPaths } from './shim';
import { applyBrowserOpenEnvironment, browserOpenShimPaths, writeBrowserOpenShim } from './shim';
import type { BrowserAuthTracker } from './tracker';

const MAX_BODY_BYTES = 16 * 1024;
const TOKEN_HEADER = 'x-caxri-token';

interface BrowserOpenOwner {
    provider?: string;
    sessionId: string;
}

type UnattributedReason = 'unknownSession' | 'unownedProcess';

function hasLiveSessionOwner(
    owners: ReadonlyMap<number, BrowserOpenOwner>,
    sessionId: string,
): boolean {
    for (const owner of owners.values()) {
        if (owner.sessionId === sessionId) return true;
    }
    return false;
}

export interface BrowserOpenServerOptions {
    hasSession: (sessionId: string) => boolean;
    logger: StructuredLogger;
    owners: () => ReadonlyMap<number, BrowserOpenOwner>;
    sampleProcessTable?: () => Promise<ProcessTable>;
    /**
     * Overrides the socket path for tests. Defaults to a short hashed path under `defaultUnixSocketDirectory()` so deep
     * profile directories never exceed the portable AF_UNIX `sun_path` limit.
     */
    socketPath?: string;
    /**
     * Overrides the random token for tests.
     */
    token?: string;
    tracker: Pick<BrowserAuthTracker, 'record'>;
    userDataPath: string;
    writeShim?: (options: { userDataPath: string }) => Promise<BrowserOpenShimPaths>;
}

function isAuthorizedToken(provided: string | string[] | undefined, expected: string): boolean {
    if (typeof provided !== 'string') return false;
    const providedBuffer = Buffer.from(provided, 'utf8');
    const expectedBuffer = Buffer.from(expected, 'utf8');
    if (providedBuffer.length !== expectedBuffer.length) return false;
    return timingSafeEqual(providedBuffer, expectedBuffer);
}

function parsePositivePid(raw: string | null): number {
    if (!raw) return 0;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function readBoundedBody(request: IncomingMessage, maxBytes: number): Promise<string | undefined> {
    return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let isSettled = false;
        const finish = (value: string | undefined): void => {
            if (isSettled) return;
            isSettled = true;
            resolve(value);
        };
        request.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
                finish(undefined);
                return;
            }
            chunks.push(chunk);
        });
        request.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
        request.on('error', () => finish(undefined));
    });
}

/**
 * Local Unix-socket HTTP receiver for the `open` shim. Accepts authenticated `POST /open` form payloads, classifies the
 * URL, attributes the request to its owning Session (falling back to parent-chain PID inspection when env vars were
 * stripped), and feeds {@link BrowserAuthTracker}. Never logs URLs, hosts, codes, commands, or cwd values.
 */
export class BrowserOpenServer {
    private readonly shimPaths: BrowserOpenShimPaths;
    private server?: Server;
    private closed = false;
    readonly socketPath: string;
    readonly token: string;

    constructor(private readonly options: BrowserOpenServerOptions) {
        const profileDigest = createHash('sha256')
            .update(options.userDataPath)
            .digest('hex')
            .slice(0, 12);
        this.socketPath =
            options.socketPath ??
            unixSocketPath(
                defaultUnixSocketDirectory(),
                `caxri-browser-${profileDigest}-${process.pid}.sock`,
            );
        this.token = options.token ?? randomBytes(32).toString('hex');
        this.shimPaths = browserOpenShimPaths(options.userDataPath);
    }

    private isClosed(): boolean {
        return this.closed;
    }

    private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
        if (request.method !== 'POST' || request.url !== '/open') {
            response.writeHead(404).end();
            return;
        }
        if (!isAuthorizedToken(request.headers[TOKEN_HEADER], this.token)) {
            response.writeHead(403).end();
            return;
        }
        const rawBody = await readBoundedBody(request, MAX_BODY_BYTES);
        if (rawBody === undefined) {
            response.writeHead(413).end();
            request.destroy();
            return;
        }
        // Respond immediately before any optional process-table fallback so the detached curl exits right away.
        response.writeHead(204).end();
        const parameters = new URLSearchParams(rawBody);
        const rawUrl = parameters.get('url') ?? '';
        const classified = classifyBrowserOpenUrl(rawUrl);
        if (!classified) return;
        const pid = parsePositivePid(parameters.get('pid'));
        const parentPid = parsePositivePid(parameters.get('parentPid'));
        const claimedSessionId = parameters.get('sessionId')?.trim() ?? '';
        const rawProvider = parameters.get('provider')?.trim();
        const claimedProvider =
            rawProvider !== undefined && rawProvider.length > 0 ? rawProvider : undefined;
        const owners = this.options.owners();
        let table: ProcessTable | undefined;
        if (pid > 1 || parentPid > 1) {
            try {
                table = await (this.options.sampleProcessTable ?? (() => sampleProcessTable()))();
            } catch {
                table = undefined;
            }
        }
        let sessionId: string | undefined;
        let provider: string | undefined;
        let trackedPid = 0;
        let unattributedReason: UnattributedReason = 'unknownSession';
        if (table && pid > 1 && table.get(pid) !== undefined) {
            const owner = findOwningRoot(pid, table, owners);
            if (owner && this.options.hasSession(owner.sessionId)) {
                sessionId = owner.sessionId;
                provider =
                    claimedSessionId === owner.sessionId
                        ? (claimedProvider ?? owner.provider)
                        : owner.provider;
                // If `open` was called directly by a long-lived Session root shell/provider, pass pid 0 so the marker
                // uses the short post-exit hold rather than waiting for the Session itself to stop.
                trackedPid = owners.has(pid) ? 0 : pid;
            } else {
                unattributedReason = owner ? 'unknownSession' : 'unownedProcess';
            }
        } else if (table && parentPid > 1 && table.get(parentPid) !== undefined) {
            const owner = findOwningRoot(parentPid, table, owners);
            if (owner && this.options.hasSession(owner.sessionId)) {
                sessionId = owner.sessionId;
                provider =
                    claimedSessionId === owner.sessionId
                        ? (claimedProvider ?? owner.provider)
                        : owner.provider;
                trackedPid = 0;
            } else {
                unattributedReason = owner ? 'unknownSession' : 'unownedProcess';
            }
        } else if (claimedSessionId && this.options.hasSession(claimedSessionId)) {
            const isLaunchdChild = parentPid === 1 && !owners.has(pid);
            const hasOwner = hasLiveSessionOwner(owners, claimedSessionId);
            if (!isLaunchdChild && (table === undefined || hasOwner)) {
                sessionId = claimedSessionId;
                provider = claimedProvider;
                trackedPid = table === undefined && pid > 1 && !owners.has(pid) ? pid : 0;
            } else {
                unattributedReason = 'unownedProcess';
            }
        }
        if (!sessionId) {
            this.options.logger.write('info', logEventCatalog.terminal.browserAuthShown, {
                fields: {
                    attributed: false,
                    hasUserCode: Boolean(classified.userCode),
                    kind: classified.kind,
                    provider: null,
                    reason: unattributedReason,
                },
            });
            return;
        }
        this.options.tracker.record({
            sessionId,
            kind: classified.kind,
            host: classified.host,
            ...(classified.userCode && { userCode: classified.userCode }),
            command: parameters.get('command') ?? '',
            cwd: parameters.get('cwd') ?? '',
            ...(provider && { provider }),
            pid: trackedPid,
        });
    }

    /**
     * Returns a copy of `base` with the shim PATH override, default `BROWSER`, and authentication context attached.
     */
    environment(
        base: NodeJS.ProcessEnv,
        terminal: { id: string; sessionId: string; provider?: string },
    ): NodeJS.ProcessEnv {
        const context: BrowserOpenEnvironmentContext = {
            shimsDir: this.shimPaths.shimsDir,
            openPath: this.shimPaths.openPath,
            socketPath: this.socketPath,
            token: this.token,
            sessionId: terminal.sessionId,
            terminalId: terminal.id,
            ...(terminal.provider && { provider: terminal.provider }),
        };
        return applyBrowserOpenEnvironment(base, context);
    }

    async start(): Promise<void> {
        if (this.closed || this.server) return;
        try {
            await (this.options.writeShim ?? writeBrowserOpenShim)({
                userDataPath: this.options.userDataPath,
            });
        } catch (error) {
            this.options.logger.write('warn', logEventCatalog.terminal.browserAuthServerFailed, {
                fields: { reason: 'shimWriteFailed', ...errorLogFields(error) },
            });
            return;
        }
        try {
            await ensureUnixSocketDirectory(this.socketPath);
            await rm(this.socketPath, { force: true });
            const server = createServer((request, response) => {
                void this.handleRequest(request, response).catch((error: unknown) => {
                    if (!response.headersSent) response.writeHead(500).end();
                    this.options.logger.write(
                        'warn',
                        logEventCatalog.terminal.browserAuthServerFailed,
                        { fields: { reason: 'requestFailed', ...errorLogFields(error) } },
                    );
                });
            });
            await new Promise<void>((resolve, reject) => {
                const handleError = (error: Error): void => {
                    server.removeAllListeners('listening');
                    reject(error);
                };
                server.once('error', handleError);
                server.once('listening', () => {
                    server.off('error', handleError);
                    resolve();
                });
                server.listen(this.socketPath);
            });
            if (this.isClosed()) {
                server.close();
                await rm(this.socketPath, { force: true });
                return;
            }
            await chmod(this.socketPath, 0o600);
            this.server = server;
        } catch (error) {
            this.options.logger.write('warn', logEventCatalog.terminal.browserAuthServerFailed, {
                fields: { reason: 'listenFailed', ...errorLogFields(error) },
            });
        }
    }

    async close(): Promise<void> {
        this.closed = true;
        const { server } = this;
        this.server = undefined;
        if (server) {
            await new Promise<void>((resolve) => {
                server.close(() => resolve());
            });
        }
        await rm(this.socketPath, { force: true });
    }
}
