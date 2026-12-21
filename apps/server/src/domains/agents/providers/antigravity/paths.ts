import { join } from 'node:path';

import type { AgentEnvironment } from '../../contract';
import { isOpaqueAgentSessionId } from '../../contract';
import type { AgentTranscriptLocation } from '../../transcript-security';

/**
 * Antigravity keeps its CLI state under `~/.gemini/antigravity-cli` and reads no environment variable that relocates
 * it; only `agy acp`'s `--gemini-dir` flag does. Verified against `agy` 1.4.11.
 */
export function antigravityStateDirectory(environment: AgentEnvironment): string {
    return join(environment.homeDirectory, '.gemini', 'antigravity-cli');
}

/**
 * The user-global hooks file every `agy` process reads, shared with Antigravity's other Gemini-based surfaces.
 */
export function antigravityHooksPath(environment: AgentEnvironment): string {
    return join(environment.homeDirectory, '.gemini', 'config', 'hooks.json');
}

/**
 * The per-conversation record whose presence proves a conversation can be resumed locally.
 */
export function antigravityConversationPath(
    environment: AgentEnvironment,
    conversationId: string,
): string {
    return join(antigravityStateDirectory(environment), 'conversations', `${conversationId}.db`);
}

/**
 * Locates Antigravity's per-conversation JSONL transcript (`brain/<id>/.system_generated/logs/transcript.jsonl`),
 * enabling Continue in new Chat, Copy Transcript Path, and the Terminal Info transcript link. Implemented via
 * `locateTranscript` rather than `transcriptPath` so older DB-only conversations without a JSONL log still resume.
 */
export function locateAntigravityTranscript(
    context: { agentSessionId: string; cwd: string },
    environment: AgentEnvironment,
    signal?: AbortSignal,
): Promise<AgentTranscriptLocation | undefined> {
    signal?.throwIfAborted();
    if (!isOpaqueAgentSessionId(context.agentSessionId)) return Promise.resolve(undefined);
    const brainRoot = join(antigravityStateDirectory(environment), 'brain');
    const systemRoot = join(brainRoot, context.agentSessionId, '.system_generated');
    const logsRoot = join(systemRoot, 'logs');
    return Promise.resolve({
        anchorRoot: brainRoot,
        baseRoot: systemRoot,
        root: logsRoot,
        path: join(logsRoot, 'transcript.jsonl'),
    });
}
