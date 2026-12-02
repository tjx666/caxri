import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { chmod, rm } from 'node:fs/promises';
import type { Server, Socket } from 'node:net';
import { createServer } from 'node:net';

import type { AgentProvider } from '@caxri/protocol';
import { agentProviderIds, mobileAttentionQuestionSchema } from '@caxri/protocol';
import { ensureUnixSocketDirectory } from '@caxri/system';

import { isOpaqueAgentSessionId } from '../contract';
import type { AgentLifecyclePhase, AgentLifecycleSignal } from './contract';
import { agentLifecyclePhases } from './contract';
import type {
    AgentHookSignalDiagnostic,
    AgentHookSignalPresence,
    AgentHookSignalRejectionReason,
    AgentHookSignalResult,
} from './server-diagnostics';

export type {
    AgentHookSignalDiagnostic,
    AgentHookSignalRejectionReason,
    AgentHookSignalResult,
} from './server-diagnostics';
import { validateToolSignal } from './tool-signal';
import { validateTurnOutcomeSignal } from './turn-outcome-signal';

const MAX_SIGNAL_BYTES = 4_096;
const MAX_ATTENTION_BYTES = 64 * 1_024;
const MAX_PHASE_LENGTH = 64;
const MAX_AGENT_CWD_LENGTH = 1_024;
const MAX_AGENT_ID_LENGTH = 256;
const MAX_AGENT_SESSION_ID_LENGTH = 256;
const MAX_AGENT_TURN_ID_LENGTH = 256;

interface RegisteredLaunch {
    launchId: string;
    provider?: AgentProvider;
    terminalId: string;
    /**
     * The turn an Antigravity `Stop` ends; see {@link withStopTurn}.
     */
    openTurn?: { agentSessionId?: string; agentTurnId: string };
}

interface HookWireAuth {
    launchId: string;
    provider: AgentProvider;
    schemaVersion: number;
    terminalId: string;
    token: string;
}

interface HookWireContext extends HookWireAuth {
    phase: AgentLifecyclePhase;
    protocolVersion: number;
}

interface HookWireSignal extends AgentLifecycleSignal, HookWireContext {
    kind?: undefined;
}

interface HookWireBridgeStarted extends HookWireContext {
    kind: 'bridgeStarted';
}

export interface HookWireAttention extends HookWireContext {
    kind: 'attention';
    attentionKind: 'permission' | 'question';
    toolName: string;
    summary: string;
    questions: Array<{
        question: string;
        header: string;
        multiSelect: boolean;
        options: Array<{ label: string; description?: string }>;
    }>;
}

type HookWirePacket = HookWireBridgeStarted | HookWireSignal | HookWireAttention;

function isProvider(value: unknown): value is AgentProvider {
    return typeof value === 'string' && agentProviderIds.includes(value as AgentProvider);
}

function isPhase(value: unknown): value is AgentLifecyclePhase {
    return typeof value === 'string' && agentLifecyclePhases.includes(value as AgentLifecyclePhase);
}

/**
 * Shared by the known-phase and unknown-phase paths so a forward-compatible phase gets exactly the identifier bounds a
 * known one does. Order matters: the first failing field names the rejection reason.
 */
function validateAgentIdentity(
    signal: Record<string, unknown>,
):
    | Extract<
          AgentHookSignalRejectionReason,
          'invalidAgentId' | 'invalidAgentSessionId' | 'invalidAgentTurnId'
      >
    | undefined {
    for (const [field, max, reason] of [
        ['agentId', MAX_AGENT_ID_LENGTH, 'invalidAgentId'],
        ['agentSessionId', MAX_AGENT_SESSION_ID_LENGTH, 'invalidAgentSessionId'],
        ['agentTurnId', MAX_AGENT_TURN_ID_LENGTH, 'invalidAgentTurnId'],
    ] as const) {
        const value = signal[field];
        if (
            value !== undefined &&
            (typeof value !== 'string' || value.length > max || !isOpaqueAgentSessionId(value))
        )
            return reason;
    }
    return undefined;
}

/**
 * Shape-only validation. A path that clears this gate is still an unproven provider claim; it becomes durable state
 * only after `WorkbenchRootService.observeAgentCwd` matches it against real Git worktree topology.
 */
function validateAgentCwd(signal: Record<string, unknown>): 'invalidAgentCwd' | undefined {
    const cwd = signal.agentCwd;
    if (
        cwd !== undefined &&
        (typeof cwd !== 'string' ||
            cwd.length === 0 ||
            cwd.length > MAX_AGENT_CWD_LENGTH ||
            !cwd.startsWith('/') ||
            cwd.includes('\0'))
    )
        return 'invalidAgentCwd';
    return undefined;
}

function parsePacket(
    source: string,
):
    | { packet: HookWirePacket }
    | { reason: AgentHookSignalRejectionReason }
    | { context: HookWireAuth & AgentHookSignalPresence; unknownPhase: string } {
    let value: unknown;
    try {
        value = JSON.parse(source);
    } catch {
        return { reason: 'invalidJson' };
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return { reason: 'invalidSignal' };
    const signal = value as Record<string, unknown>;
    if (
        signal.protocolVersion !== 1 ||
        typeof signal.schemaVersion !== 'number' ||
        typeof signal.launchId !== 'string' ||
        typeof signal.terminalId !== 'string' ||
        typeof signal.token !== 'string' ||
        !isProvider(signal.provider) ||
        typeof signal.phase !== 'string' ||
        signal.phase.length === 0 ||
        signal.phase.length > MAX_PHASE_LENGTH
    ) {
        return { reason: 'invalidSignal' };
    }
    if (!isPhase(signal.phase)) {
        if (signal.kind !== undefined) return { reason: 'invalidSignal' };
        const identityReason = validateAgentIdentity(signal);
        if (identityReason) return { reason: identityReason };
        const cwdReason = validateAgentCwd(signal);
        if (cwdReason) return { reason: cwdReason };
        if (signal.agentToolUseId !== undefined) return { reason: 'invalidAgentToolUseId' };
        if (signal.worktreeCreateIntent !== undefined || signal.worktreeCreatePath !== undefined)
            return { reason: 'invalidSignal' };
        if (
            signal.agentPromptDigest !== undefined ||
            signal.agentResponseDigest !== undefined ||
            signal.agentContentOverflow !== undefined ||
            signal.agentResponseByteLength !== undefined ||
            signal.agentFailure !== undefined ||
            signal.agentResponseStop !== undefined ||
            signal.agentTurnContinues !== undefined ||
            signal.agentBackgroundWork !== undefined
        ) {
            return { reason: 'invalidAgentDigest' };
        }
        return {
            unknownPhase: signal.phase,
            context: {
                launchId: signal.launchId,
                provider: signal.provider,
                schemaVersion: signal.schemaVersion,
                terminalId: signal.terminalId,
                token: signal.token,
                hasAgentCwd: signal.agentCwd !== undefined,
                hasAgentSessionId: signal.agentSessionId !== undefined,
                hasAgentTurnId: signal.agentTurnId !== undefined,
            },
        };
    }
    if (signal.kind === 'attention') {
        if (
            signal.provider !== 'claude' ||
            signal.phase !== 'attentionRequested' ||
            !['permission', 'question'].includes(String(signal.attentionKind)) ||
            typeof signal.toolName !== 'string' ||
            signal.toolName.length > 100 ||
            typeof signal.summary !== 'string' ||
            signal.summary.length > 500 ||
            !mobileAttentionQuestionSchema.array().max(4).safeParse(signal.questions).success ||
            (signal.attentionKind === 'question' &&
                (!Array.isArray(signal.questions) || signal.questions.length === 0))
        )
            return { reason: 'invalidSignal' };
        return { packet: signal as unknown as HookWireAttention };
    }
    if (signal.kind === 'bridgeStarted')
        return { packet: signal as unknown as HookWireBridgeStarted };
    if (signal.kind !== undefined) return { reason: 'invalidSignal' };
    // `alert` is Server-only (see `AgentLifecycleSignal.alert`): a wire packet must not suppress or force a waiting alert.
    if ('alert' in signal) return { reason: 'invalidSignal' };
    const identityReason = validateAgentIdentity(signal);
    if (identityReason) return { reason: identityReason };
    for (const [field, phase] of [
        ['agentPromptDigest', 'turnStarted'],
        ['agentResponseDigest', 'turnFinished'],
    ] as const) {
        const digest = signal[field];
        if (
            digest !== undefined &&
            (typeof digest !== 'string' ||
                !/^[a-f0-9]{64}$/u.test(digest) ||
                signal.phase !== phase ||
                signal.agentId !== undefined)
        )
            return { reason: 'invalidAgentDigest' };
    }
    if (signal.agentContentOverflow !== undefined && signal.agentContentOverflow !== true)
        return { reason: 'invalidAgentDigest' };
    // Server Core alone proves a continuation (`withStopTurn`, the work tracker); a hook never claims one.
    if (signal.agentContinuedTurnId !== undefined) return { reason: 'invalidSignal' };
    const outcomeReason = validateTurnOutcomeSignal(signal);
    if (outcomeReason) return { reason: outcomeReason };
    const cwdReason = validateAgentCwd(signal);
    if (cwdReason) return { reason: cwdReason };
    const toolReason = validateToolSignal(signal, signal.phase);
    if (toolReason) return { reason: toolReason };
    return { packet: signal as unknown as HookWireSignal };
}

/**
 * Records only whether each optional identifier was present. `agentCwd` and `worktreeCreateIntent` are what make the
 * worktree-following path observable at all, and both are existence-only here: the directory and the classified command
 * never reach diagnostics.
 */
function diagnosticFields(signal: HookWireSignal) {
    return {
        hasAgentCwd: signal.agentCwd !== undefined,
        hasAgentSessionId: signal.agentSessionId !== undefined,
        hasAgentTurnId: signal.agentTurnId !== undefined,
        phase: signal.phase,
        provider: signal.provider,
        terminalId: signal.terminalId,
        worktreeCreateIntent: signal.worktreeCreateIntent === true,
    };
}

function packetDiagnosticFields(packet: HookWirePacket) {
    return {
        ...(packet.kind === undefined && {
            hasAgentSessionId: packet.agentSessionId !== undefined,
        }),
        phase: packet.phase,
        provider: packet.provider,
        terminalId: packet.terminalId,
    };
}

/**
 * Antigravity's `Stop` carries only the conversation id, not the turn it ends. `agy` runs one turn per conversation at
 * a time, so a main-Agent `Stop` ends the turn its launch's first `PreInvocation` opened in the same conversation, and
 * takes that turn's id like every other provider's `Stop` does.
 *
 * A first call that arrives while that turn is still open continues it: agy drops a `Stop` sent while helpers still run
 * (`fullyIdle: false`, see the bridge), then re-enters the model loop in the same conversation once they finish, with a
 * new first call and a new step-count turn id. Without `agentContinuedTurnId` the delegation lifecycle read that as
 * another turn replacing its task and settled it `answer_unavailable` (`turn_changed`) although agy went on to answer.
 */
function withStopTurn(
    signal: HookWireSignal,
    launch: RegisteredLaunch | undefined,
): HookWireSignal {
    if (!launch || signal.agentId || signal.provider !== 'antigravity') return signal;
    if (signal.phase === 'turnStarted') {
        const previous = launch.openTurn;
        launch.openTurn = signal.agentTurnId
            ? { agentSessionId: signal.agentSessionId, agentTurnId: signal.agentTurnId }
            : undefined;
        return previous &&
            signal.agentTurnId &&
            previous.agentSessionId === signal.agentSessionId &&
            previous.agentTurnId !== signal.agentTurnId
            ? { ...signal, agentContinuedTurnId: previous.agentTurnId }
            : signal;
    }
    const { openTurn } = launch;
    if (
        !openTurn ||
        signal.agentTurnId ||
        (signal.phase !== 'turnFinished' && signal.phase !== 'turnFailed') ||
        openTurn.agentSessionId !== signal.agentSessionId
    )
        return signal;
    launch.openTurn = undefined;
    return { ...signal, agentTurnId: openTurn.agentTurnId };
}

/**
 * Authenticated local signal boundary. Provider hooks can report only a phase, opaque PTY generation, bounded opaque
 * provider identifiers, a worktree-create classification, and the event's own bounded absolute working directory;
 * prompt text, tool arguments, tool results, and provider hook payloads never cross into Caxri.
 */
export class AgentHookServer {
    private readonly launchesByToken = new Map<string, RegisteredLaunch>();
    private server?: Server;

    constructor(
        readonly socketPath: string,
        private readonly schemaVersions: Readonly<Record<AgentProvider, number>>,
        /**
         * Separates an irrelevant authenticated signal from a downstream processing failure.
         */
        private readonly onSignal: (
            signal: AgentLifecycleSignal,
        ) => AgentHookSignalResult | Promise<AgentHookSignalResult>,
        private readonly onDiagnostic: (diagnostic: AgentHookSignalDiagnostic) => void = () => {},
        private readonly onAttention: (
            request: HookWireAttention,
            signal: AbortSignal,
        ) => Promise<{
            decision?: 'allow' | 'deny';
            answers?: Record<string, string>;
        } | null> = () => Promise.resolve(null),
    ) {}

    private accept(socket: Socket): void {
        socket.setEncoding('utf8');
        let source = '';
        let isSettled = false;
        let receivedAt: number | undefined;
        const attentionAbort = new AbortController();
        const didSettle = (diagnostic: AgentHookSignalDiagnostic): boolean => {
            if (isSettled) return false;
            isSettled = true;
            this.onDiagnostic(
                receivedAt === undefined || diagnostic.outcome === 'started'
                    ? diagnostic
                    : { ...diagnostic, handlingMs: performance.now() - receivedAt },
            );
            return true;
        };
        socket.setTimeout(2_500, () => {
            didSettle({ outcome: 'rejected', reason: 'transportTimeout' });
            socket.destroy();
        });
        socket.on('data', (chunk: string) => {
            if (isSettled) return;
            receivedAt ??= performance.now();
            source += chunk;
            if (
                Buffer.byteLength(source, 'utf8') >
                (source.includes('"kind":"attention"') ? MAX_ATTENTION_BYTES : MAX_SIGNAL_BYTES)
            ) {
                didSettle({ outcome: 'rejected', reason: 'payloadTooLarge' });
                socket.destroy();
            }
        });
        socket.on('end', async () => {
            if (isSettled) return;
            const parsed = parsePacket(source);
            if ('reason' in parsed) {
                didSettle({ outcome: 'rejected', reason: parsed.reason });
                socket.end('{"ok":false}\n');
                return;
            }
            if ('unknownPhase' in parsed) {
                const authorization = this.authorizationOutcome(parsed.context);
                const presence = {
                    hasAgentCwd: parsed.context.hasAgentCwd,
                    hasAgentSessionId: parsed.context.hasAgentSessionId,
                    hasAgentTurnId: parsed.context.hasAgentTurnId,
                    provider: parsed.context.provider,
                    receivedPhase: parsed.unknownPhase,
                    terminalId: parsed.context.terminalId,
                };
                if (authorization?.disposition === 'rejected') {
                    didSettle({
                        ...presence,
                        outcome: 'rejected',
                        reason: authorization.reason,
                    });
                    socket.end('{"ok":false}\n');
                    return;
                }
                didSettle({
                    ...presence,
                    outcome: 'ignored',
                    reason: authorization?.reason ?? 'unknownPhase',
                });
                socket.end('{"ok":true,"ignored":true}\n');
                return;
            }
            const { packet } = parsed;
            const authorization = this.authorizationOutcome(packet);
            if (authorization?.disposition === 'rejected') {
                didSettle({
                    ...packetDiagnosticFields(packet),
                    outcome: 'rejected',
                    reason: authorization.reason,
                });
                socket.end('{"ok":false}\n');
                return;
            }
            if (authorization?.disposition === 'ignored') {
                didSettle({
                    ...packetDiagnosticFields(packet),
                    outcome: 'ignored',
                    reason: authorization.reason,
                });
                // A benign nested-CLI signal still needs an "ok" reply so the bridge exits 0 instead of printing
                // "caxri-hook: signal_rejected" to the nested CLI's stderr for a mismatch that is not a security
                // problem (see the JSDoc on authorizationOutcome).
                socket.end('{"ok":true,"ignored":true}\n');
                return;
            }
            if (packet.kind === 'bridgeStarted') {
                didSettle({ ...packetDiagnosticFields(packet), outcome: 'started' });
                socket.end('{"ok":true}\n');
                return;
            }
            if (packet.kind === 'attention') {
                socket.setTimeout(125_000);
                try {
                    const answer = await this.onAttention(packet, attentionAbort.signal);
                    didSettle({ ...packetDiagnosticFields(packet), outcome: 'accepted' });
                    socket.end(`${JSON.stringify({ ok: Boolean(answer), ...answer })}\n`);
                } catch {
                    didSettle({
                        ...packetDiagnosticFields(packet),
                        outcome: 'rejected',
                        reason: 'downstreamRejected',
                    });
                    socket.end('{"ok":false}\n');
                }
                return;
            }
            const signal = withStopTurn(packet, this.launchesByToken.get(packet.token));
            let result: AgentHookSignalResult;
            try {
                result = await this.onSignal(signal);
            } catch {
                result = { disposition: 'rejected' };
            }
            if (
                !didSettle(
                    result.disposition === 'rejected'
                        ? {
                              ...diagnosticFields(signal),
                              outcome: 'rejected',
                              reason: 'downstreamRejected',
                          }
                        : result.disposition === 'ignored'
                          ? {
                                ...diagnosticFields(signal),
                                outcome: 'ignored',
                                reason: result.reason,
                            }
                          : { ...diagnosticFields(signal), outcome: 'accepted' },
                )
            )
                return;
            socket.end(
                result.disposition === 'accepted'
                    ? `${JSON.stringify({ ok: true, context: result.context })}\n`
                    : result.disposition === 'ignored'
                      ? '{"ok":true,"ignored":true}\n'
                      : '{"ok":false}\n',
            );
        });
        socket.on('error', () => {
            attentionAbort.abort();
            didSettle({ outcome: 'rejected', reason: 'transportError' });
        });
        socket.on('close', () => attentionAbort.abort());
    }

    /**
     * Classifies an authenticated-token signal as fully authorized (`undefined`), benign but not actionable
     * (`'ignored'`), or a genuine security or protocol problem (`'rejected'`).
     *
     * `providerMismatch` is `'ignored'` rather than `'rejected'`: a Terminal running provider A's CLI can spawn
     * provider B's CLI as a nested subprocess (for example, Claude Code shelling out to `codex`), and the
     * `CAXRI_HOOK_*` environment is inherited by that child process, so the nested CLI's own hook fires with the parent
     * Terminal's token but its own provider id. That is not a forged or malicious signal, so it should not be logged or
     * surfaced as a rejection, and the bridge must still see an `"ok"` reply so the nested CLI's hook script does not
     * print `caxri-hook: signal_rejected` to stderr for something benign.
     *
     * `schemaMismatch` only rejects a signal whose `schemaVersion` is _newer_ than this server build expects. The
     * bridge learns the schema from the `CAXRI_HOOK_SCHEMA_*` launch environment of the Terminal that ran it, and that
     * environment came from this very instance, so a mismatch is not a routine multi-build situation any more (issue
     * #557 moved the schema out of the shared provider file for exactly that reason). It remains a bound rather than an
     * equality check because the token, not the schema, authenticates the launch: schema bumps to date have been
     * additive (see `git show b3f718b5`), and a genuinely breaking wire change must bump `protocolVersion` instead of
     * relying on schema rejection to gate compatibility.
     */
    private authorizationOutcome(
        signal: HookWireAuth,
    ):
        | { disposition: 'ignored'; reason: 'providerMismatch' }
        | { disposition: 'rejected'; reason: AgentHookSignalRejectionReason }
        | undefined {
        const launch = this.launchesByToken.get(signal.token);
        if (!launch) return { disposition: 'rejected', reason: 'unknownToken' };
        if (launch.launchId !== signal.launchId)
            return { disposition: 'rejected', reason: 'launchMismatch' };
        if (launch.terminalId !== signal.terminalId)
            return { disposition: 'rejected', reason: 'terminalMismatch' };
        if (launch.provider && launch.provider !== signal.provider)
            return { disposition: 'ignored', reason: 'providerMismatch' };
        if (signal.schemaVersion > this.schemaVersions[signal.provider])
            return { disposition: 'rejected', reason: 'schemaMismatch' };
        return undefined;
    }

    async start(): Promise<void> {
        if (this.server) return;
        await ensureUnixSocketDirectory(this.socketPath);
        await rm(this.socketPath, { force: true });
        // Async PreToolUse provenance must finish before the acknowledgement, so keep the writable half open after the
        // bridge finishes sending its payload. Every accept path explicitly ends or destroys the socket.
        const server = createServer({ allowHalfOpen: true }, (socket) => this.accept(socket));
        this.server = server;
        try {
            await new Promise<void>((resolve, reject) => {
                function onError(error: Error) {
                    server.off('listening', onListening);
                    reject(error);
                }
                function onListening() {
                    server.off('error', onError);
                    resolve();
                }
                server.once('error', onError);
                server.once('listening', onListening);
                server.listen(this.socketPath);
            });
            await chmod(this.socketPath, 0o600);
        } catch (error) {
            this.server = undefined;
            if (server.listening)
                await new Promise<void>((resolve) => {
                    server.close(() => resolve());
                });
            await rm(this.socketPath, { force: true });
            throw error;
        }
    }

    register(terminalId: string, launchId: string, provider?: AgentProvider): string {
        const token = randomBytes(32).toString('hex');
        this.launchesByToken.set(token, { launchId, provider, terminalId });
        return token;
    }

    unregister(token: string): void {
        this.launchesByToken.delete(token);
    }

    async close(): Promise<void> {
        this.launchesByToken.clear();
        const server = this.server;
        this.server = undefined;
        if (server?.listening)
            await new Promise<void>((resolve) => {
                server.close(() => resolve());
            });
        await rm(this.socketPath, { force: true });
    }
}
