import type { AgentChatPatchOperation } from '@caxri/protocol';
import { coerce, lt } from 'semver';

import { readVersion } from '../../../agents';
import { isRecord, stringField } from '../../chat-items';
import type { AgentChatSessionHost, ChatProcessEnd } from '../../chat-provider';
import { AgentChatStartError } from '../../chat-provider';
import type { JsonRpcServerRequest } from '../../json-rpc-connection';
import { JsonRpcConnection } from '../../json-rpc-connection';
import type { AcpDialect } from './dialect';
import { ACP_PROTOCOL_VERSION, acpInitializeParameters } from './items';
import type { AcpUpdates } from './updates';

/**
 * Opening an ACP Chat: the `initialize` handshake, then `session/new` for a conversation that is not bound yet, or
 * `session/load` replaying a bound one through the session's updates. Every failure closes the connection and rejects
 * with an {@link AgentChatStartError} carrying a closed reason.
 */

type Json = Record<string, unknown>;

const HANDSHAKE_TIMEOUT_MS = 15_000;
const SESSION_OPEN_TIMEOUT_MS = 30_000;

/**
 * Closes the connection that failed to open and rejects with `error`.
 */
async function failAcpStart(
    connection: JsonRpcConnection,
    error: AgentChatStartError,
): Promise<never> {
    await connection.close();
    throw error;
}

/**
 * Whether `version` (free text such as `agy 1.4.11`) names a release older than `minimum`; an unreadable version is not
 * older, so a CLI with an unexpected version string still gets its chance.
 */
function isOlderThan(version: unknown, minimum: string): boolean {
    const parsed = typeof version === 'string' ? coerce(version) : null;
    return parsed !== null && lt(parsed, minimum);
}

/**
 * `initialize`, returning the agent's result. `dialect` names the agent in errors and sets its oldest supported CLI.
 * `spawnFailure` reports how the process ended if it never started, which explains a failed handshake better than the
 * handshake error does. A failed handshake from a CLI older than the dialect's `minimumVersion` (one that has no ACP
 * server yet) and a handshake whose `agentInfo.version` is older both fail as `unsupported_version`.
 */
async function initializeAcpConnection(
    connection: JsonRpcConnection,
    dialect: Pick<AcpDialect, 'clientCapabilities' | 'label' | 'minimumVersion' | 'provider'>,
    options: { clientVersion: string; executable: string },
    spawnFailure: () => ChatProcessEnd | undefined,
): Promise<Json> {
    const { label, minimumVersion } = dialect;
    const tooOld = new AgentChatStartError(
        'unsupported_version',
        `This ${label} version does not support Chat`,
    );
    let initialized: unknown;
    try {
        initialized = await connection.request(
            'initialize',
            acpInitializeParameters(options.clientVersion, dialect.clientCapabilities),
            HANDSHAKE_TIMEOUT_MS,
        );
    } catch {
        const failure = spawnFailure();
        if (failure?.reason === 'spawnFailed')
            return failAcpStart(
                connection,
                failure.code === 'ENOENT'
                    ? new AgentChatStartError('executable_not_found', `${label} CLI was not found`)
                    : new AgentChatStartError('spawn_failed', `${label} could not be started`),
            );
        if (
            minimumVersion !== undefined &&
            isOlderThan(await readVersion(dialect.provider, options.executable), minimumVersion)
        )
            return failAcpStart(connection, tooOld);
        return failAcpStart(
            connection,
            new AgentChatStartError('handshake_failed', `${label} did not complete its handshake`),
        );
    }
    if (
        !isRecord(initialized) ||
        initialized.protocolVersion !== ACP_PROTOCOL_VERSION ||
        (minimumVersion !== undefined &&
            isOlderThan(
                isRecord(initialized.agentInfo) ? initialized.agentInfo.version : undefined,
                minimumVersion,
            ))
    )
        return failAcpStart(connection, tooOld);
    return initialized;
}

/**
 * Starts a conversation. With `sessionId`, the agent must adopt that client-chosen id (Grok Build reads it from
 * `_meta.sessionId`); without one, the agent's returned `sessionId` names the conversation.
 */
async function newAcpSession(
    connection: JsonRpcConnection,
    label: string,
    parameters: Json,
    sessionId?: string,
): Promise<Json & { sessionId: string }> {
    let result: unknown;
    try {
        result = await connection.request('session/new', parameters, SESSION_OPEN_TIMEOUT_MS);
    } catch {
        return failAcpStart(
            connection,
            new AgentChatStartError('handshake_failed', `${label} could not start a conversation`),
        );
    }
    const returned = isRecord(result) ? result.sessionId : undefined;
    if (
        typeof returned !== 'string' ||
        !isRecord(result) ||
        !/^[\w-]{1,200}$/u.test(returned) ||
        (sessionId !== undefined && returned !== sessionId)
    )
        return failAcpStart(
            connection,
            new AgentChatStartError(
                'handshake_failed',
                `${label} did not return this conversation`,
            ),
        );
    return { ...result, sessionId: returned };
}

/**
 * Replays a bound conversation through `session/load`, which streams the history as session updates into `updates`
 * before it answers, then applies it as one reset.
 */
async function loadAcpSession(
    connection: JsonRpcConnection,
    dialect: Pick<AcpDialect, 'annotateReplay' | 'label' | 'settledReplayTurns'>,
    parameters: Json,
    sessionId: string | undefined,
    updates: AcpUpdates,
    apply: (operations: AgentChatPatchOperation[]) => void,
): Promise<unknown> {
    updates.beginReplay();
    let result: unknown;
    try {
        result = await connection.request('session/load', parameters, SESSION_OPEN_TIMEOUT_MS);
    } catch {
        updates.endReplay(false);
        return failAcpStart(
            connection,
            new AgentChatStartError(
                'resume_failed',
                `${dialect.label} could not resume this conversation`,
            ),
        );
    }
    const operations = updates.endReplay(true, dialect.settledReplayTurns);
    apply(
        dialect.annotateReplay ? await dialect.annotateReplay(operations, sessionId) : operations,
    );
    return result;
}

/**
 * Extracts the `update` payload and optional `_meta.agentTimestampMs` from a notification matching `activeSessionId`.
 */
export function readAcpNotification(
    parameters: Json,
    activeSessionId: string | undefined,
): { update: Json; agentTimestampMs: unknown } | undefined {
    const target = stringField(parameters.sessionId);
    if (target && activeSessionId && target !== activeSessionId) return undefined;
    const update = isRecord(parameters.update) ? parameters.update : undefined;
    if (!update) return undefined;
    const meta = isRecord(parameters._meta) ? parameters._meta : undefined;
    return { update, agentTimestampMs: meta?.agentTimestampMs };
}

/**
 * Spawns one ACP JSON-RPC child process with the session host's executable, environment, and handlers, dropping late
 * traffic once `isCurrent(connection)` becomes false (for example after recycling an idle process).
 */
function createAcpConnection(
    dialect: Pick<AcpDialect, 'label'>,
    host: Pick<
        AgentChatSessionHost,
        'cwd' | 'environment' | 'executable' | 'processGroups' | 'spawnProcess'
    >,
    arguments_: string[],
    handlers: {
        isCurrent: (connection: JsonRpcConnection) => boolean;
        onNotification: (method: string, parameters: Json) => void;
        onServerRequest: (connection: JsonRpcConnection, request: JsonRpcServerRequest) => void;
        onSpawnFailure: (end: ChatProcessEnd) => void;
        onEnd: (end: ChatProcessEnd) => void;
    },
): JsonRpcConnection {
    const connection: JsonRpcConnection = new JsonRpcConnection({
        label: dialect.label,
        jsonrpc: true,
        executable: host.executable,
        args: arguments_,
        cwd: host.cwd,
        environment: host.environment,
        spawnProcess: host.spawnProcess,
        processGroups: host.processGroups,
        handlers: {
            onNotification: (method, parameters) => {
                if (handlers.isCurrent(connection)) handlers.onNotification(method, parameters);
            },
            onServerRequest: (request) => {
                if (handlers.isCurrent(connection)) handlers.onServerRequest(connection, request);
            },
            onEnd: (end) => {
                if (end.reason === 'spawnFailed') handlers.onSpawnFailure(end);
                if (handlers.isCurrent(connection)) handlers.onEnd(end);
            },
        },
    });
    return connection;
}

/**
 * Runs the `initialize` handshake and opens or resumes the ACP conversation on `connection`.
 */
async function openAcpConversation(options: {
    connection: JsonRpcConnection;
    dialect: Pick<
        AcpDialect,
        | 'annotateReplay'
        | 'clientCapabilities'
        | 'label'
        | 'minimumVersion'
        | 'provider'
        | 'settledReplayTurns'
    >;
    host: Pick<
        AgentChatSessionHost,
        'apply' | 'clientVersion' | 'cwd' | 'environment' | 'executable'
    >;
    isSessionBound: boolean;
    sessionId: string | undefined;
    sessionParameters: () => Json;
    newSessionParameters: () => Json;
    onInitialized?: (initialized: Json) => void;
    spawnFailure: () => ChatProcessEnd | undefined;
    updates: AcpUpdates;
}): Promise<{
    outcome: 'resumed' | 'started';
    sessionId: string | undefined;
    opened: unknown;
    initializeMs: number;
    openSessionMs: number;
}> {
    const initStartedAt = performance.now();
    const initialized = await initializeAcpConnection(
        options.connection,
        options.dialect,
        options.host,
        options.spawnFailure,
    );
    const initializeMs = Math.round(performance.now() - initStartedAt);
    options.onInitialized?.(initialized);
    const openStartedAt = performance.now();
    if (options.isSessionBound) {
        const opened = await loadAcpSession(
            options.connection,
            options.dialect,
            { ...options.sessionParameters(), sessionId: options.sessionId },
            options.sessionId,
            options.updates,
            (operations) => options.host.apply(operations),
        );
        return {
            outcome: 'resumed',
            sessionId: options.sessionId,
            opened,
            initializeMs,
            openSessionMs: Math.round(performance.now() - openStartedAt),
        };
    }
    const created = await newAcpSession(
        options.connection,
        options.dialect.label,
        options.newSessionParameters(),
        options.sessionId,
    );
    return {
        outcome: 'started',
        sessionId: created.sessionId,
        opened: created,
        initializeMs,
        openSessionMs: Math.round(performance.now() - openStartedAt),
    };
}

/**
 * Spawns one ACP child process, records its connection through `onConnection`, and runs `openAcpConversation` with
 * spawn-failure tracking wired up.
 */
export async function connectAndOpenAcpSession(options: {
    dialect: Parameters<typeof openAcpConversation>[0]['dialect'];
    host: AgentChatSessionHost;
    arguments_: string[];
    isCurrent: (connection: JsonRpcConnection) => boolean;
    onConnection: (connection: JsonRpcConnection) => void;
    onNotification: (method: string, parameters: Json) => void;
    onServerRequest: (connection: JsonRpcConnection, request: JsonRpcServerRequest) => void;
    onEnd: (end: ChatProcessEnd) => void;
    onOpening?: () => void;
    isSessionBound: boolean;
    sessionId: string | undefined;
    sessionParameters: () => Json;
    newSessionParameters: () => Json;
    onInitialized?: (initialized: Json) => void;
    updates: AcpUpdates;
}): Promise<Awaited<ReturnType<typeof openAcpConversation>>> {
    let spawnFailure: ChatProcessEnd | undefined;
    const connection = createAcpConnection(options.dialect, options.host, options.arguments_, {
        isCurrent: options.isCurrent,
        onNotification: options.onNotification,
        onServerRequest: options.onServerRequest,
        onSpawnFailure: (end) => {
            spawnFailure = end;
        },
        onEnd: options.onEnd,
    });
    options.onConnection(connection);
    options.onOpening?.();
    return openAcpConversation({
        connection,
        dialect: options.dialect,
        host: options.host,
        isSessionBound: options.isSessionBound,
        sessionId: options.sessionId,
        sessionParameters: options.sessionParameters,
        newSessionParameters: options.newSessionParameters,
        onInitialized: options.onInitialized,
        spawnFailure: () => spawnFailure,
        updates: options.updates,
    });
}
