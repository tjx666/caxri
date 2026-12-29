import { Buffer } from 'node:buffer';

import { CaxriError } from '@caxri/protocol';

import type { ChatProcessEnd, SpawnChatProcess } from './chat-provider';
import { ProviderProcess } from './provider-process';
import type { ProviderGroupRegistration } from './provider-process-groups';

/**
 * Largest single protocol frame accepted from the provider. A resumed Codex thread returns its whole history in one
 * response, so the bound is generous, but an unbounded buffer would let a misbehaving child exhaust Server Core
 * memory.
 */
const MAX_FRAME_BYTES = 32 * 1024 * 1024;
/**
 * Bytes Caxri may queue on the provider's stdin. Outgoing frames are small (a message is at most 100k characters), so a
 * provider this far behind has stopped reading and the connection is failed instead of buffering without limit.
 */
const MAX_PENDING_WRITE_BYTES = 8 * 1024 * 1024;
const NEWLINE = 0x0a;

export interface JsonRpcServerRequest {
    id: number | string;
    method: string;
    params: Record<string, unknown>;
}

interface JsonRpcConnectionHandlers {
    onNotification(method: string, parameters: Record<string, unknown>): void;
    onServerRequest(request: JsonRpcServerRequest): void;
    onEnd(end: ChatProcessEnd): void;
}

export interface JsonRpcConnectionOptions {
    executable: string;
    args: readonly string[];
    cwd: string;
    environment: NodeJS.ProcessEnv;
    handlers: JsonRpcConnectionHandlers;
    /**
     * Provider name for Caxri-authored errors, such as `Codex app-server`.
     */
    label: string;
    /**
     * Whether outgoing frames carry `jsonrpc: '2.0'`. ACP requires it; the Codex app-server omits it.
     */
    jsonrpc?: boolean;
    /**
     * Test seam for a fake child process. Always called with piped stdio.
     */
    spawnProcess?: SpawnChatProcess;
    /**
     * Where the provider's process group is recorded; see {@link ProviderProcess}.
     */
    processGroups?: ProviderGroupRegistration;
}

/**
 * Error the provider returned for one request. `message` is provider text and must not be logged.
 */
export class JsonRpcRequestError extends Error {
    constructor(
        readonly code: number | undefined,
        message: string,
        readonly data?: unknown,
    ) {
        super(message);
    }
}

export interface JsonRpcRequestTimeout {
    /**
     * Rejects with `TIMEOUT` after this many milliseconds without a response or a matching notification.
     */
    idleMs: number;
    /**
     * Hard upper bound in milliseconds regardless of activity, so a runaway notification stream cannot hang the request
     * indefinitely.
     */
    maxMs: number;
    /**
     * When provided, incoming notifications for which this returns true reset the `idleMs` timer.
     */
    resetOnNotification?: (method: string, parameters: Record<string, unknown>) => boolean;
}

interface PendingRequest {
    resolve(result: unknown): void;
    reject(error: Error): void;
    onResponse?: () => void;
    timer?: NodeJS.Timeout;
    maxTimer?: NodeJS.Timeout;
    resetIdle?: () => void;
    resetOnNotification?: (method: string, parameters: Record<string, unknown>) => boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * One newline-delimited JSON-RPC connection to a provider over stdio, shared by the Codex app-server and Grok Build's
 * ACP agent. Frames are classified by shape, because the Codex app-server omits the `jsonrpc` field: `id` + `method` is
 * a server request, `method` alone a notification, and `id` with `result` or `error` a response.
 *
 * @see https://github.com/openai/codex/tree/main/codex-rs/app-server
 * @see https://agentclientprotocol.com/protocol/overview
 */
export class JsonRpcConnection {
    private readonly process: ProviderProcess;

    private readonly pending = new Map<number, PendingRequest>();

    private nextId = 1;

    /**
     * Raw bytes of the frame still being received. Frames are split on the newline byte before decoding (UTF-8 never
     * uses 0x0a inside a multi-byte sequence), so the size bound is exact and checked before anything is parsed.
     */
    private partial: Buffer[] = [];

    private partialBytes = 0;

    private hasEnded = false;

    /**
     * Lifetime aggregates reported once when the process exits.
     */
    readonly counters = { droppedFrames: 0, serverRequests: 0, notifications: 0 };

    constructor(private readonly options: JsonRpcConnectionOptions) {
        this.process = new ProviderProcess(options);
        const { child } = this.process;
        child.stdout.on('data', (chunk: Buffer) => this.receive(chunk));
        child.stdin.on('error', () => this.end({ reason: 'writeFailed' }));
        child.once('error', (error: NodeJS.ErrnoException) =>
            this.end({ reason: 'spawnFailed', code: error.code }),
        );
        child.once('close', (exitCode, signal) => this.end({ reason: 'exited', exitCode, signal }));
    }

    private write(message: Record<string, unknown>): void {
        if (this.hasEnded) return;
        if (this.process.child.stdin.writableLength > MAX_PENDING_WRITE_BYTES) {
            this.end({ reason: 'writeFailed' });
            this.process.signal('SIGKILL');
            return;
        }
        try {
            const frame = this.options.jsonrpc ? { jsonrpc: '2.0', ...message } : message;
            this.process.child.stdin.write(`${JSON.stringify(frame)}\n`);
        } catch {
            this.end({ reason: 'writeFailed' });
        }
    }

    /**
     * Fails the connection for a frame past {@link MAX_FRAME_BYTES}. Returns `true` when it did.
     */
    private rejectsOversizedFrame(bytes: number): boolean {
        if (bytes <= MAX_FRAME_BYTES) return false;
        this.partial = [];
        this.partialBytes = 0;
        this.end({ reason: 'frameTooLarge' });
        this.process.signal('SIGKILL');
        return true;
    }

    private receive(chunk: Buffer): void {
        if (this.hasEnded) return;
        let start = 0;
        let newline = chunk.indexOf(NEWLINE);
        while (newline !== -1) {
            const tail = chunk.subarray(start, newline);
            if (this.rejectsOversizedFrame(this.partialBytes + tail.length)) return;
            const frame = this.partial.length > 0 ? Buffer.concat([...this.partial, tail]) : tail;
            this.partial = [];
            this.partialBytes = 0;
            this.handleLine(frame.toString('utf8'));
            // A handler may have ended the connection; TypeScript cannot see that through the call.
            if (!this.isOpen) return;
            start = newline + 1;
            newline = chunk.indexOf(NEWLINE, start);
        }
        if (start === chunk.length) return;
        const rest = chunk.subarray(start);
        if (this.rejectsOversizedFrame(this.partialBytes + rest.length)) return;
        this.partial.push(rest);
        this.partialBytes += rest.length;
    }

    private handleLine(line: string): void {
        if (!line.trim()) return;
        let frame: unknown;
        try {
            frame = JSON.parse(line);
        } catch {
            this.counters.droppedFrames += 1;
            return;
        }
        if (!isRecord(frame)) {
            this.counters.droppedFrames += 1;
            return;
        }
        const { id, method } = frame;
        const parameters = isRecord(frame.params) ? frame.params : {};
        if (typeof method === 'string') {
            if (typeof id === 'number' || typeof id === 'string') {
                this.counters.serverRequests += 1;
                this.options.handlers.onServerRequest({ id, method, params: parameters });
            } else {
                for (const pending of this.pending.values())
                    if (pending.resetIdle && pending.resetOnNotification?.(method, parameters))
                        pending.resetIdle();
                this.counters.notifications += 1;
                this.options.handlers.onNotification(method, parameters);
            }
            return;
        }
        /**
         * Caxri numbers its requests, so a string id answers a request it never sent: Grok Build emits responses such
         * as `skills-reload` for its own internal calls on the same stream.
         */
        if (typeof id === 'string') return;
        if (typeof id !== 'number') {
            this.counters.droppedFrames += 1;
            return;
        }
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.maxTimer) clearTimeout(entry.maxTimer);
        entry.onResponse?.();
        if (isRecord(frame.error)) {
            const { code, message, data } = frame.error;
            entry.reject(
                new JsonRpcRequestError(
                    typeof code === 'number' ? code : undefined,
                    typeof message === 'string' ? message : `${this.options.label} request failed`,
                    data,
                ),
            );
        } else entry.resolve(frame.result);
    }

    private end(end: ChatProcessEnd): void {
        if (this.hasEnded) return;
        this.hasEnded = true;
        for (const entry of this.pending.values()) {
            if (entry.timer) clearTimeout(entry.timer);
            if (entry.maxTimer) clearTimeout(entry.maxTimer);
            entry.reject(new CaxriError('UNAVAILABLE', `${this.options.label} stopped`));
        }
        this.pending.clear();
        this.options.handlers.onEnd(end);
    }

    get pid(): number | undefined {
        return this.process.pid;
    }

    get isOpen(): boolean {
        return !this.hasEnded;
    }

    /**
     * Sends one request. `timeout` bounds handshake-style calls; a turn's own lifetime is never bounded here. Passing a
     * {@link JsonRpcRequestTimeout} resets the idle deadline on matching notifications up to `maxMs`. `onResponse` runs
     * synchronously when the response is read, before any later frame of the same read is handled, so a caller can tell
     * which notifications arrived after its response; the awaited result settles only later.
     */
    request(
        method: string,
        parameters: unknown,
        timeout?: number | JsonRpcRequestTimeout,
        onResponse?: () => void,
    ): Promise<unknown> {
        if (this.hasEnded)
            return Promise.reject(
                new CaxriError('UNAVAILABLE', `${this.options.label} is not running`),
            );
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const entry: PendingRequest = { resolve, reject, onResponse };
            const failTimeout = (): void => {
                if (entry.timer) clearTimeout(entry.timer);
                if (entry.maxTimer) clearTimeout(entry.maxTimer);
                this.pending.delete(id);
                reject(new CaxriError('TIMEOUT', `${this.options.label} ${method} timed out`));
            };
            if (typeof timeout === 'number') {
                entry.timer = setTimeout(failTimeout, timeout);
                entry.timer.unref();
            } else if (timeout !== undefined) {
                entry.resetOnNotification = timeout.resetOnNotification;
                entry.resetIdle = () => {
                    if (entry.timer) clearTimeout(entry.timer);
                    entry.timer = setTimeout(failTimeout, timeout.idleMs);
                    entry.timer.unref();
                };
                entry.resetIdle();
                if (timeout.maxMs > timeout.idleMs) {
                    entry.maxTimer = setTimeout(failTimeout, timeout.maxMs);
                    entry.maxTimer.unref();
                }
            }
            this.pending.set(id, entry);
            this.write({ id, method, params: parameters });
        });
    }

    notify(method: string, parameters?: unknown): void {
        this.write(parameters === undefined ? { method } : { method, params: parameters });
    }

    respond(id: number | string, result: unknown): void {
        this.write({ id, result });
    }

    respondError(id: number | string, code: number, message: string): void {
        this.write({ id, error: { code, message } });
    }

    /**
     * Closes stdin (both providers exit on EOF), then escalates to SIGTERM and SIGKILL on the process group.
     */
    async close(): Promise<void> {
        this.end({ reason: 'closed' });
        await this.process.terminate();
    }
}
