import { agentProviderCatalog, CaxriError, isCaxriError } from '@caxri/protocol';
import type { AsyncSemaphore, StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';

import type { AgentEnvironment, AgentService } from '../../agents';
import {
    hasTitleNamingMaterial,
    lowCostSandboxFailureReason,
    readAgentTitleContext,
    sampleAgentTitle,
} from '../../agents';
import type { CaxriDatabase } from '../../db';

/**
 * Extra samples after a `SKIP` once the reply is available. Two keep a conversation that draws `SKIP` one time in five
 * from staying `Untitled` in all but about one Session in a hundred; see `sampleAgentTitle`.
 */
export const TURN_FINISHED_SKIP_RETRIES = 2;

/**
 * Closed cause of a `failed` naming attempt. Provider stderr stays out of diagnostics, but "failed" alone cannot tell a
 * missing CLI from a timeout or a signed-out account whose CLI exited non-zero.
 */
export function automaticNamingFailure(error: unknown): string {
    if (isCaxriError(error)) return error.code.toLowerCase();
    const failure = error as { code?: unknown; exitCode?: unknown };
    if (failure.code === 'ENOENT' || failure.code === 'EACCES') return 'spawn';
    if (typeof failure.exitCode === 'number') return 'exit';
    return 'unknown';
}

export interface SuggestSessionTitleDependencies {
    agents: AgentService;
    database: CaxriDatabase;
    environment: AgentEnvironment;
    executions: AsyncSemaphore;
    logger: StructuredLogger;
}

/**
 * Generates a title on the user's request from the primary Agent's conversation, regardless of `titleMode` or the
 * automatic naming state, and returns it without applying it. The caller commits it through `session.rename`, which
 * claims manual ownership so automatic naming never replaces a name the user asked for.
 */
export async function suggestSessionTitle(
    dependencies: SuggestSessionTitleDependencies,
    sessionId: string,
    signal?: AbortSignal,
): Promise<{ title: string }> {
    const { agents, database, environment, executions, logger } = dependencies;
    const startedAt = performance.now();
    let provider: string | undefined;
    let reason:
        | 'completed'
        | 'noAgent'
        | 'unsupported'
        | 'insufficientContext'
        | 'rejected'
        | 'skipped'
        | 'cancelled'
        | 'failed'
        | NonNullable<ReturnType<typeof lowCostSandboxFailureReason>> = 'failed';
    let failure: string | undefined;
    try {
        const session = database.getSession(sessionId);
        if (!session) throw new CaxriError('NOT_FOUND', 'Session not found');
        const terminal =
            session.primaryAgentTerminalId && database.getTerminal(session.primaryAgentTerminalId);
        if (!terminal || !terminal.provider) {
            reason = 'noAgent';
            throw new CaxriError('UNAVAILABLE', 'This Session has no Agent conversation to name');
        }
        provider = terminal.provider;
        /**
         * Grok Build names its own conversations and keeps no transcript this service can read, so a request for it
         * could only fail later as `insufficientContext` (issue #4221).
         */
        if (!agentProviderCatalog[terminal.provider].capabilities.titleSuggestion) {
            reason = 'unsupported';
            throw new CaxriError(
                'UNAVAILABLE',
                `${agentProviderCatalog[terminal.provider].displayName} names its own conversations`,
            );
        }
        const terminalProvider = terminal.provider;
        const sampled = await executions.run(async () => {
            signal?.throwIfAborted();
            const context = await readAgentTitleContext(database, terminal.id, environment, signal);
            if (!hasTitleNamingMaterial(context)) return;
            return sampleAgentTitle({
                context,
                generate: (prompt) =>
                    agents.generateTitle(terminalProvider, {
                        cwd: terminal.cwd,
                        prompt,
                        signal,
                    }),
                skipRetries: TURN_FINISHED_SKIP_RETRIES,
            });
        });
        if (!sampled || !('title' in sampled)) {
            reason =
                sampled && sampled.reason !== 'abandoned' ? sampled.reason : 'insufficientContext';
            throw new CaxriError('UNAVAILABLE', 'Not enough conversation to name this Session yet');
        }
        reason = 'completed';
        return { title: sampled.title };
    } catch (error) {
        if (signal?.aborted) reason = 'cancelled';
        else if (reason === 'failed') {
            const sandboxReason = lowCostSandboxFailureReason(error);
            if (sandboxReason) reason = sandboxReason;
            else failure = automaticNamingFailure(error);
        }
        throw error;
    } finally {
        logger.write(
            reason === 'failed' ? 'warn' : 'info',
            logEventCatalog.agent.titleSuggestionFinished,
            {
                durationMs: performance.now() - startedAt,
                fields: {
                    provider: provider ?? null,
                    reason,
                    ...(failure && { failure }),
                    sessionId,
                },
            },
        );
    }
}
