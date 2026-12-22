import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readBoundedRegularFileText } from '@caxri/system';
import { expandLaunchArguments } from '@caxri/utils';
import { parse } from 'smol-toml';

import type { AgentProviderLowCostGenerationContext } from '../../contract';
import { prepareLowCostSandbox } from '../../low-cost-sandbox';
import { agentCommandEnvironment, assertAgentRenameVersion } from '../../rename';
import { runAgentTextCommand } from '../../text-generation';
import { resolveCodexHome } from './paths';

const CODEX_LOW_COST_GENERATION_MINIMUM_VERSION = '0.122.0';
const CODEX_LOW_COST_MODEL = 'gpt-5.6-luna';

function parseCodexText(stdout: string): string {
    let text = '';
    for (const line of stdout.split('\n')) {
        try {
            const event = JSON.parse(line) as {
                item?: { text?: unknown; type?: unknown };
                type?: unknown;
            };
            if (
                event.type === 'item.completed' &&
                event.item?.type === 'agent_message' &&
                typeof event.item.text === 'string'
            ) {
                text = event.item.text.trim();
            }
        } catch {
            // Non-JSON diagnostics and unrelated stream events are ignored.
        }
    }
    return text;
}

/**
 * The model routing a low-cost Codex command must reproduce. `arguments` are `-c` overrides to append; `model` replaces
 * the low-cost default only when the conversation runs on a custom provider, because that provider may not serve it.
 */
export interface CodexLowCostModelRouting {
    arguments: string[];
    model?: string;
}

type TomlTable = Record<string, unknown>;

/**
 * Codex's built-in provider id. Selecting it explicitly routes exactly like selecting nothing.
 */
const DEFAULT_CODEX_MODEL_PROVIDER = 'openai';

/**
 * `config.toml` is hand-written configuration; anything larger is not one Caxri should parse on every naming attempt.
 */
const CODEX_CONFIG_MAX_BYTES = 1024 * 1024;

const BARE_TOML_KEY = /^[\w-]+$/u;

function isTable(value: unknown): value is TomlTable {
    return (
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        !(value instanceof Date)
    );
}

async function readTomlTable(path: string): Promise<TomlTable> {
    try {
        const table = parse(await readBoundedRegularFileText(path, CODEX_CONFIG_MAX_BYTES));
        return isTable(table) ? table : {};
    } catch {
        /**
         * A missing or malformed file selects nothing; Codex reports its own configuration errors to the conversation.
         */
        return {};
    }
}

function tomlKey(key: string): string {
    return BARE_TOML_KEY.test(key) ? key : JSON.stringify(key);
}

/**
 * Serializes a parsed TOML value back into the inline form `codex -c key=value` accepts. JSON string escapes are a
 * subset of TOML basic-string escapes, so `JSON.stringify` is a valid TOML string literal.
 */
function inlineTomlValue(value: unknown): string {
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return `[${value.map(inlineTomlValue).join(', ')}]`;
    if (isTable(value))
        return `{ ${Object.entries(value)
            .map(([key, entry]) => `${tomlKey(key)} = ${inlineTomlValue(entry)}`)
            .join(', ')} }`;
    if (typeof value === 'string') return JSON.stringify(value);
    return String(value);
}

/**
 * Reads a `-c key=value` override's value. Codex parses it as TOML and falls back to the raw string, so both
 * `model_provider=relay` and `model_provider="relay"` name the same provider.
 */
function overrideString(raw: string): string {
    try {
        const parsed = parse(`value = ${raw}`).value;
        return typeof parsed === 'string' ? parsed : raw;
    } catch {
        return raw;
    }
}

interface LaunchSelection {
    model?: string;
    modelProvider?: string;
    profile?: string;
}

function readLaunchSelection(launchArguments: readonly string[]): LaunchSelection {
    const selection: LaunchSelection = {};
    const tokens = expandLaunchArguments(launchArguments);
    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        /**
         * Codex's own arguments end at `--`; anything after it is the opening prompt.
         */
        if (token === '--') break;
        const separator = token.startsWith('--') ? token.indexOf('=') : -1;
        const flag = separator === -1 ? token : token.slice(0, separator);
        if (!['-c', '--config', '-m', '--model', '-p', '--profile'].includes(flag)) continue;
        const value = separator === -1 ? tokens.at(++index) : token.slice(separator + 1);
        if (value === undefined) break;
        if (flag === '-m' || flag === '--model') selection.model = value;
        else if (flag === '-p' || flag === '--profile') selection.profile = value;
        else {
            const assignment = value.indexOf('=');
            if (assignment === -1) continue;
            const key = value.slice(0, assignment).trim();
            const raw = value.slice(assignment + 1).trim();
            if (key === 'model_provider') selection.modelProvider = overrideString(raw);
            else if (key === 'model') selection.model = overrideString(raw);
        }
    }
    return selection;
}

function stringField(table: TomlTable, key: string): string | undefined {
    const value = table[key];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Resolves the model provider a Codex conversation launched with these arguments uses, so `codex exec
 * --ignore-user-config` can generate through the same account. Ignoring user config keeps the user's MCP servers,
 * hooks, and instructions out of the generation, but it also drops a custom `[model_providers.<id>]` definition and the
 * `model_provider` selection, which silently moved title generation onto the ChatGPT login: a user whose conversations
 * run through a custom provider saw every Session stay `Untitled` once that login ran out of quota.
 *
 * Precedence follows Codex: launch `-c` overrides, then the `-p` profile file (`$CODEX_HOME/<name>.config.toml`), then
 * `config.toml`. A provider table found in either file is passed inline; a built-in provider id needs none.
 */
export async function resolveCodexLowCostModelRouting(
    launchArguments: readonly string[],
    codexHome: string,
): Promise<CodexLowCostModelRouting> {
    const launch = readLaunchSelection(launchArguments);
    const [base, profile] = await Promise.all([
        readTomlTable(join(codexHome, 'config.toml')),
        launch.profile
            ? readTomlTable(join(codexHome, `${launch.profile}.config.toml`))
            : Promise.resolve<TomlTable>({}),
    ]);
    const modelProvider =
        launch.modelProvider ??
        stringField(profile, 'model_provider') ??
        stringField(base, 'model_provider');
    if (!modelProvider || modelProvider === DEFAULT_CODEX_MODEL_PROVIDER) return { arguments: [] };
    const definitions = [profile.model_providers, base.model_providers].filter(isTable);
    const definition = definitions.map((tables) => tables[modelProvider]).find(isTable);
    const model = launch.model ?? stringField(profile, 'model') ?? stringField(base, 'model');
    return {
        arguments: [
            ...(definition
                ? ['-c', `model_providers.${tomlKey(modelProvider)}=${inlineTomlValue(definition)}`]
                : []),
            '-c',
            `model_provider=${JSON.stringify(modelProvider)}`,
        ],
        ...(model && { model }),
    };
}

/**
 * Codex has no CLI switch for its global AGENTS.md. The macOS host sandbox therefore denies both global instruction
 * files and the Project itself while leaving provider authentication and model network access intact.
 */
export async function generateCodexLowCostText(
    context: AgentProviderLowCostGenerationContext,
    systemInstructions: string,
    operation: string,
    timeoutMs?: number,
): Promise<string> {
    assertAgentRenameVersion('codex', context.version, CODEX_LOW_COST_GENERATION_MINIMUM_VERSION);
    const codexHome = resolveCodexHome(context.environment);
    const isolatedPrefix = join(tmpdir(), 'caxri-codex-text-');
    const [routing, isolatedDirectory] = await Promise.all([
        resolveCodexLowCostModelRouting(context.launchArguments ?? [], codexHome),
        mkdtemp(isolatedPrefix),
    ]);
    try {
        const sandbox = await prepareLowCostSandbox({
            projectDirectory: context.cwd,
            configDirectory: codexHome,
            executable: context.executable,
            isolatedDirectory,
            instructionNames: ['AGENTS.md', 'AGENTS.override.md'],
        });
        const output = await runAgentTextCommand({
            arguments: [
                ...sandbox.arguments,
                context.executable,
                'exec',
                '--ephemeral',
                '--ignore-user-config',
                '--ignore-rules',
                '--disable',
                'codex_hooks',
                '--disable',
                'shell_tool',
                '--disable',
                'multi_agent',
                '--disable',
                'apps',
                '--skip-git-repo-check',
                '-m',
                routing.model ?? CODEX_LOW_COST_MODEL,
                ...routing.arguments,
                '-c',
                'model_reasoning_effort="low"',
                '-c',
                'project_doc_max_bytes=0',
                '-c',
                'project_doc_fallback_filenames=[]',
                '-c',
                'web_search="disabled"',
                '-s',
                'read-only',
                '--json',
                '-',
            ],
            cwd: isolatedDirectory,
            environment: await agentCommandEnvironment(context.environment),
            executable: sandbox.executable,
            input: `${systemInstructions}\n\n${context.prompt}`,
            limits: timeoutMs === undefined ? undefined : { timeoutMs },
            operation,
            signal: context.signal,
        });
        return parseCodexText(output);
    } finally {
        await rm(isolatedDirectory, { recursive: true, force: true });
    }
}
