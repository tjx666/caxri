import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CaxriError } from '@caxri/protocol';
import { coerce, gte } from 'semver';

import type { AgentEnvironment, AgentProviderLowCostGenerationContext } from '../../contract';
import { prepareLowCostSandbox } from '../../low-cost-sandbox';
import { agentCommandEnvironment, assertAgentRenameVersion } from '../../rename';
import { runAgentTextCommand } from '../../text-generation';
import { readAntigravityScratchConversations } from './conversation-database';
import { ANTIGRAVITY_HELPER_ENVIRONMENT } from './usage-command';

/**
 * The first `agy` whose headless stream reads a prompt from stdin, reports the conversation id, and deletes a named
 * conversation with `conversations clean <id>` without racing its executor. Verified against `agy` 1.5.24.
 */
const ANTIGRAVITY_LOW_COST_GENERATION_MINIMUM_VERSION = '1.5.24';

/**
 * `agy` 1.6.0 added the shared local CLI server (`Shared Server` in `settings.json`). Passing `--no-server` keeps a
 * sandboxed helper run embedded so it cannot attach to a daemon with the user's hooks and MCP servers loaded.
 */
const ANTIGRAVITY_NO_SERVER_MINIMUM_VERSION = '1.6.0';

/**
 * Billed against the account's Gemini quota group, so naming never draws on the `Claude & GPT` group a Session may be
 * using for its own work.
 */
const ANTIGRAVITY_LOW_COST_MODEL = 'gemini-helium-low';

/**
 * Every run's isolated folder starts with this, which is how a leftover run is recognized in `agy`'s history.
 */
const ANTIGRAVITY_SCRATCH_FOLDER_PREFIX = 'caxri-antigravity-text-';

const CLEAN_TIMEOUT_MS = 15_000;

/**
 * Files under `~/.gemini` a throwaway run must not read: the global instructions, which would steer the title, and the
 * user's hooks and MCP servers, which would run their commands (Caxri's own Session hooks included) for a conversation
 * that is not a Session. `agy` has no switch for either, and it starts without them when they are unreadable.
 */
const ANTIGRAVITY_DENIED_CONFIG_FILES = [
    'GEMINI.md',
    'AGENTS.md',
    'config/hooks.json',
    'config/mcp_config.json',
];

/**
 * Longer than any generation's timeout, so a scratch folder this old belongs to a run that can no longer be in flight.
 */
const SCRATCH_FOLDER_STALE_MS = 30 * 60_000;

async function isRunInFlight(folder: string): Promise<boolean> {
    try {
        return Date.now() - (await stat(folder)).mtimeMs < SCRATCH_FOLDER_STALE_MS;
    } catch {
        return false;
    }
}

interface AntigravityStreamEvent {
    event?: unknown;
    result?: { response?: unknown; status?: unknown };
}

/**
 * The reply of the run's one turn, from the closing `result` event of `--output-format stream-json`.
 */
export function parseAntigravityResponse(stdout: string): string {
    for (const line of stdout.split('\n').toReversed()) {
        let parsed: AntigravityStreamEvent;
        try {
            parsed = JSON.parse(line) as AntigravityStreamEvent;
        } catch {
            // Diagnostics and partial lines are not stream events.
            continue;
        }
        if (parsed.event !== 'result') continue;
        if (parsed.result?.status !== 'SUCCESS' || typeof parsed.result.response !== 'string')
            throw new CaxriError('UNAVAILABLE', 'Antigravity did not finish the generation');
        return parsed.result.response.trim();
    }
    throw new CaxriError('UNAVAILABLE', 'Antigravity did not finish the generation');
}

/**
 * Deletes every finished throwaway conversation, this run's included. A run removes its folder before sweeping, so a
 * folder still on disk marks a run in flight (a concurrent naming call, or another Caxri instance sharing the same
 * `agy` state) and its conversation is left alone, unless the folder is older than any run can last: then a crashed
 * Server left it behind. Runs whatever happened to the generation, and a failure here never fails it: a conversation it
 * misses is found again by the next run's sweep.
 */
async function cleanScratchConversations(
    context: AgentProviderLowCostGenerationContext,
    environment: NodeJS.ProcessEnv,
    cwd: string,
): Promise<void> {
    const runs = readAntigravityScratchConversations(
        context.environment,
        ANTIGRAVITY_SCRATCH_FOLDER_PREFIX,
    );
    const inFlight = await Promise.all(runs.map(({ folder }) => isRunInFlight(folder)));
    const ids = runs.flatMap(({ conversationId }, index) =>
        inFlight[index] ? [] : [conversationId],
    );
    if (ids.length === 0) return;
    try {
        await runAgentTextCommand({
            arguments: ['conversations', 'clean', '--yes', ...ids],
            cwd,
            environment,
            executable: context.executable,
            input: '',
            limits: { timeoutMs: CLEAN_TIMEOUT_MS },
            operation: 'Antigravity scratch conversation cleanup',
        });
    } catch {
        // Left for the next run's sweep; the failure carries no content worth reporting.
    }
}

/**
 * `agy` has no switch that keeps a headless run out of its history, turns off tools, or replaces its system prompt. So
 * the run happens in an isolated folder under the host sandbox, which denies the Project and
 * `ANTIGRAVITY_DENIED_CONFIG_FILES`; the instructions travel inside the one stdin prompt, never in argv; and the
 * conversation the run saved is deleted afterwards, found by its folder so that a timed-out or crashed run is deleted
 * too.
 */
export async function generateAntigravityLowCostText(
    context: AgentProviderLowCostGenerationContext,
    systemInstructions: string,
    operation: string,
    timeoutMs?: number,
): Promise<string> {
    assertAgentRenameVersion(
        'antigravity',
        context.version,
        ANTIGRAVITY_LOW_COST_GENERATION_MINIMUM_VERSION,
    );
    const scratchTemplate = join(tmpdir(), ANTIGRAVITY_SCRATCH_FOLDER_PREFIX);
    const [baseEnvironment, isolatedDirectory] = await Promise.all([
        agentCommandEnvironment(context.environment),
        mkdtemp(scratchTemplate),
    ]);
    const environment: NodeJS.ProcessEnv = {
        ...ANTIGRAVITY_HELPER_ENVIRONMENT,
        ...baseEnvironment,
    };
    try {
        const sandbox = await prepareLowCostSandbox({
            projectDirectory: context.cwd,
            configDirectory: antigravityConfigDirectory(context.environment),
            executable: context.executable,
            isolatedDirectory,
            instructionNames: ANTIGRAVITY_DENIED_CONFIG_FILES,
        });
        const parsedVersion = coerce(context.version);
        const serverIsolationArguments =
            parsedVersion && gte(parsedVersion, ANTIGRAVITY_NO_SERVER_MINIMUM_VERSION)
                ? ['--no-server']
                : [];
        const stdout = await runAgentTextCommand({
            arguments: [
                ...sandbox.arguments,
                context.executable,
                ...serverIsolationArguments,
                '--input-format',
                'stream-json',
                '--output-format',
                'stream-json',
                '--model',
                ANTIGRAVITY_LOW_COST_MODEL,
                '--disable-slash-commands',
            ],
            cwd: isolatedDirectory,
            environment,
            executable: sandbox.executable,
            input: `${JSON.stringify({
                event: 'user',
                message: { content: `${systemInstructions}\n\n${context.prompt}` },
            })}\n`,
            limits: timeoutMs === undefined ? undefined : { timeoutMs },
            operation,
            signal: context.signal,
        });
        return parseAntigravityResponse(stdout);
    } finally {
        await rm(isolatedDirectory, { recursive: true, force: true });
        await cleanScratchConversations(context, environment, tmpdir());
    }
}

/**
 * The folder holding the user-global instruction files every `agy` run reads.
 */
function antigravityConfigDirectory(environment: AgentEnvironment): string {
    return join(environment.homeDirectory, '.gemini');
}
