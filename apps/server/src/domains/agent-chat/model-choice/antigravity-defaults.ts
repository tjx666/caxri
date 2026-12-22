import { stripVTControlCharacters } from 'node:util';

import type { AgentChatDefaultOverride, AgentChatModel } from '@caxri/protocol';
import { CaxriError } from '@caxri/protocol';
import { readBoundedRegularFileText } from '@caxri/system';

import { ANTIGRAVITY_HELPER_ENVIRONMENT } from '../../agents';
import { atomicWriteUserConfig } from '../../atomic-file';
import { runExternalCommand } from '../../executables';
import { antigravityChatSettings } from '../launch-settings';
import type { AgentChatDefaultChoice } from './stored-choice';

/**
 * Antigravity's global model default is the `model` key of `~/.gemini/antigravity-cli/settings.json`, which `agy`'s own
 * `/model` writes and its TUI starts on. It names a model the way `agy models` lists it, with the thinking level in the
 * name (`Gemini 3.8 Flash (High)`), while a Chat sees a `model` config option (`gemini-3.8-flash`) and a separate
 * `thought_level`. `agy acp` ignores the key (measured on `agy` 1.5.14: a new session started on its own default
 * whatever the file named), so the Chat applies the default itself once it starts.
 */

const MAX_SETTINGS_BYTES = 1024 * 1024;

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The thinking level as `agy` spells it inside a model name: `high` is `High`, `xhigh` is `XHigh`.
 */
function levelName(effort: string): string {
    if (effort.toLowerCase() === 'xhigh') return 'XHigh';
    return effort.charAt(0).toUpperCase() + effort.slice(1);
}

/**
 * Reads the settings file as an object. A missing file is an empty one; a file that is not a JSON object fails, so a
 * write never replaces a file the user broke by hand with only the keys Caxri knows.
 */
async function readSettings(path: string): Promise<Json> {
    let text: string;
    try {
        text = await readBoundedRegularFileText(path, MAX_SETTINGS_BYTES);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
        throw error;
    }
    if (!text.trim()) return {};
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new CaxriError('VALIDATION', 'Antigravity settings.json is not valid JSON');
    }
    if (!isRecord(parsed))
        throw new CaxriError('VALIDATION', 'Antigravity settings.json is not a JSON object');
    return parsed;
}

const EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const LEVELLED_NAME_PATTERN = /^(.+\S)\s+\(([^()]+)\)$/u;
const ID_EFFORT_SUFFIX_PATTERN = /^(.+)[-:](none|low|medium|high|xhigh|max)$/iu;

function normalizeModelSlug(value: string): string {
    return value
        .trim()
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/gu, '-')
        .replaceAll(/^-+|-+$/gu, '');
}

function findModelEffort(model: AgentChatModel, effort: string): string | undefined {
    const lowered = effort.toLowerCase();
    return model.efforts.find((candidate) => candidate.toLowerCase() === lowered);
}

/**
 * The Chat model and effort an `agy` model name stands for, matched against the models a Chat listed: first by display
 * name (`Claude Sonnet 4.6 (Thinking)`) or display name with one of its levels (`Gemini Neon (High)`), then by model ID
 * or a normalized slug against `model.id` so a saved display name from an older `agy` release (`Gemini 4 Neon (Medium)`
 * -> `gemini-4-neon`) or a raw `agy models` identifier (`gemini-4-neon-medium`) still resolves. A name no listed model
 * matches is not a choice the Chat can apply.
 */
export function antigravityChoiceFromName(
    name: string | undefined,
    models: readonly AgentChatModel[],
): AgentChatDefaultChoice {
    const trimmed = name?.trim();
    if (!trimmed) return {};
    const lowered = trimmed.toLowerCase();
    for (const model of models) {
        if (model.displayName.toLowerCase() === lowered) return { model: model.id };
        const effort = model.efforts.find(
            (candidate) =>
                `${model.displayName} (${levelName(candidate)})`.toLowerCase() === lowered,
        );
        if (effort) return { model: model.id, effort };
    }
    for (const model of models) {
        if (model.id.toLowerCase() === lowered) return { model: model.id };
    }
    const split = LEVELLED_NAME_PATTERN.exec(trimmed) ?? ID_EFFORT_SUFFIX_PATTERN.exec(trimmed);
    if (split?.[1] && split[2]) {
        const baseSlug = normalizeModelSlug(split[1]);
        const rawEffort = split[2];
        if (baseSlug) {
            for (const model of models) {
                if (normalizeModelSlug(model.id) !== baseSlug) continue;
                const effort = findModelEffort(model, rawEffort);
                if (effort) return { model: model.id, effort };
            }
        }
    }
    const fullSlug = normalizeModelSlug(trimmed);
    if (fullSlug) {
        for (const model of models) {
            if (normalizeModelSlug(model.id) === fullSlug) return { model: model.id };
        }
    }
    return {};
}

/**
 * The model and effort Antigravity's configured launch arguments name (`--model`, `--effort`).
 */
export function antigravityLaunchDefaults(arguments_: readonly string[]): AgentChatDefaultChoice {
    const { choice } = antigravityChatSettings({
        executable: 'agy',
        args: [...arguments_],
    });
    return choice;
}

/**
 * Launch-argument overrides above `~/.gemini/antigravity-cli/settings.json` for Settings › Agents › Default model.
 */
export function antigravityDefaultOverrides(
    launch: AgentChatDefaultChoice,
): AgentChatDefaultOverride[] {
    const overrides: AgentChatDefaultOverride[] = [];
    if (launch.model) overrides.push({ key: 'model', source: 'launchArgs', value: launch.model });
    if (launch.effort)
        overrides.push({ key: 'effort', source: 'launchArgs', value: launch.effort });
    return overrides;
}

export async function readAntigravityFileDefaults(
    path: string,
    models: readonly AgentChatModel[],
): Promise<AgentChatDefaultChoice> {
    const { model } = await readSettings(path);
    return antigravityChoiceFromName(typeof model === 'string' ? model : undefined, models);
}

/**
 * Parses `agy models` stdout (`<id>\t<displayName>` rows) into grouped Chat models. Levelled rows such as
 * `gemini-4-neon-high\tGemini 4 Neon (High)` fold into one `gemini-4-neon` model with its supported efforts; unlevelled
 * rows keep their exact id and display name.
 */
export function parseAntigravityModelsOutput(stdout: string): AgentChatModel[] {
    const grouped = new Map<string, { displayName: string; efforts: Set<string> }>();
    for (const rawLine of stripVTControlCharacters(stdout).split('\n')) {
        const tabIndex = rawLine.indexOf('\t');
        if (tabIndex === -1) continue;
        const id = rawLine.slice(0, tabIndex).trim();
        const displayName = rawLine.slice(tabIndex + 1).trim();
        if (!id || !displayName) continue;
        const suffixMatch = /^(.+)-(none|low|medium|high|xhigh|max)$/u.exec(id);
        const levelMatch = LEVELLED_NAME_PATTERN.exec(displayName);
        if (suffixMatch && levelMatch && levelMatch[2].toLowerCase() === suffixMatch[2]) {
            const baseId = suffixMatch[1];
            const baseName = levelMatch[1].trim();
            const existing = grouped.get(baseId);
            if (existing) existing.efforts.add(suffixMatch[2]);
            else grouped.set(baseId, { displayName: baseName, efforts: new Set([suffixMatch[2]]) });
        } else if (!grouped.has(id)) {
            grouped.set(id, { displayName, efforts: new Set() });
        }
    }
    return [...grouped].map(([id, { displayName, efforts }]) => ({
        id,
        displayName,
        efforts: EFFORT_ORDER.filter((effort) => efforts.has(effort)),
    }));
}

interface AntigravityModelCatalog {
    models: AgentChatModel[];
    names: string[];
}

function parseAntigravityModelNames(stdout: string): string[] {
    return stripVTControlCharacters(stdout)
        .split('\n')
        .map((line) => line.split('\t', 2)[1]?.trim())
        .filter((name): name is string => Boolean(name));
}

/**
 * Keeps each model's ACP-reported `defaultEffort` across `agy models` refreshes whenever the refreshed model still
 * accepts that effort (`agy models` lists levels without marking the default).
 */
export function preserveAntigravityDefaultEfforts(
    probed: readonly AgentChatModel[],
    cached: readonly AgentChatModel[],
): AgentChatModel[] {
    const defaultEfforts = new Map(
        cached
            .filter((model) => model.defaultEffort !== undefined)
            .map((model) => [model.id, model.defaultEffort] as const),
    );
    return probed.map((model) => {
        const defaultEffort = defaultEfforts.get(model.id);
        if (!defaultEffort || model.defaultEffort !== undefined) return model;
        if (!new Set(model.efforts).has(defaultEffort)) return model;
        return { ...model, defaultEffort };
    });
}

/**
 * Queries `agy models` once and returns both the grouped Chat models and the exact display names `agy` accepts in its
 * settings file.
 */
export async function listAntigravityCatalog(executable: string): Promise<AntigravityModelCatalog> {
    const { stdout } = await runExternalCommand(executable, ['models'], {
        env: ANTIGRAVITY_HELPER_ENVIRONMENT,
        timeout: 20_000,
        maxBuffer: 256 * 1024,
    });
    return {
        models: parseAntigravityModelsOutput(stdout),
        names: parseAntigravityModelNames(stdout),
    };
}

/**
 * Lists Antigravity's available Chat models by running `agy models`, so Settings can refresh after an `agy` upgrade
 * without waiting for a new Chat session.
 */
export async function listAntigravityModels(executable: string): Promise<AgentChatModel[]> {
    return (await listAntigravityCatalog(executable)).models;
}

/**
 * Writes a default change as the `agy` model name it means, leaving every other key as it was. The model's name with
 * the chosen (or the model's default) level wins when `agy models` lists it, since a levelled model is only listed with
 * its level; otherwise the plain name. `null` for the model removes the key, so `agy`'s own default applies again.
 */
export async function writeAntigravityFileDefaults(
    path: string,
    models: readonly AgentChatModel[],
    names: readonly string[],
    change: { model?: string | null; effort?: string | null },
): Promise<void> {
    const settings = await readSettings(path);
    const current = antigravityChoiceFromName(
        typeof settings.model === 'string' ? settings.model : undefined,
        models,
    );
    const modelId = change.model === undefined ? current.model : (change.model ?? undefined);
    // A level alone needs the model the file names; never drop an unrecognized model to apply it.
    if (modelId === undefined && change.model === undefined && settings.model !== undefined)
        throw new CaxriError('VALIDATION', 'Choose an Antigravity model before its level');
    if (modelId === undefined) delete settings.model;
    else {
        const model = models.find((candidate) => candidate.id === modelId);
        if (!model)
            throw new CaxriError('VALIDATION', `Antigravity does not list the model ${modelId}`);
        const effort =
            (change.effort === undefined ? current.effort : (change.effort ?? undefined)) ??
            model.defaultEffort;
        const listedByLower = new Map(names.map((entry) => [entry.toLowerCase(), entry] as const));
        const effortSet = new Set(model.efforts);
        const levelled =
            effort && effortSet.has(effort)
                ? `${model.displayName} (${levelName(effort)})`
                : undefined;
        // When no valid effort is resolved (e.g. cold `agy models` catalog without `defaultEffort` or `{ effort: null }`),
        // prefer plain `displayName` for unlevelled models, then fall back to a listed level (`high` first).
        const fallbackLevels =
            levelled === undefined
                ? [
                      ...(effortSet.has('high') ? ['high'] : []),
                      ...model.efforts.filter((candidate) => candidate !== 'high'),
                  ].map((candidate) => `${model.displayName} (${levelName(candidate)})`)
                : [];
        const name = [levelled, model.displayName, ...fallbackLevels]
            .map((candidate) =>
                candidate === undefined ? undefined : listedByLower.get(candidate.toLowerCase()),
            )
            .find((candidate): candidate is string => candidate !== undefined);
        if (!name)
            throw new CaxriError(
                'UNAVAILABLE',
                `Antigravity's model list does not name ${model.displayName}`,
            );
        settings.model = name;
    }
    // `agy` writes this file with two-space indentation and a final newline.
    await atomicWriteUserConfig(path, `${JSON.stringify(settings, null, 2)}\n`);
}
