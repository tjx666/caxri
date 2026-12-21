import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { readBoundedRegularFileText } from '@caxri/system';
import { parse as parseJsonc } from 'jsonc-parser';

import type {
    AgentActionDiscoveryAdapter,
    AgentActionDiscoveryRoot,
    AgentEnvironment,
} from '../../../contract';
import { projectDirectories } from '../../../contract';
import { antigravityStateDirectory } from '../paths';

const MAX_INHERIT_DEPTH = 10;
const MAX_SKILLS_CONFIG_BYTES = 256 * 1024;
const MAX_PLUGIN_DIRECTORIES = 64;
const PLUGIN_MANIFEST_PATHS = [
    '.antigravity-plugin/plugin.json',
    '.gemini-plugin/plugin.json',
    'plugin.json',
] as const;
const AGENT_PLUGINS_SCHEMA_PREFIX = 'https://agent-plugins.org/schemas/';

interface SkillConfigEntry {
    path: string;
    includeOnly?: readonly string[];
    exclude?: readonly string[];
}

interface ParsedSkillsConfig {
    inherits: SkillConfigEntry[];
    entries: SkillConfigEntry[];
}

interface SkillFilter {
    includeOnly?: ReadonlySet<string>;
    exclude?: ReadonlySet<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStringArray(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const names = value.filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
    );
    return names;
}

function parseEntry(raw: unknown): SkillConfigEntry | undefined {
    if (!isRecord(raw) || typeof raw.path !== 'string' || raw.path.trim().length === 0) {
        return undefined;
    }
    const includeOnly = readStringArray(raw.include_only);
    const exclude = readStringArray(raw.exclude);
    return {
        path: raw.path.trim(),
        ...(includeOnly !== undefined && { includeOnly }),
        ...(exclude !== undefined && { exclude }),
    };
}

function parseSkillsConfig(raw: string): ParsedSkillsConfig | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return undefined;
    }
    if (!isRecord(parsed)) return undefined;
    const inherits = Array.isArray(parsed.inherits)
        ? parsed.inherits
              .map(parseEntry)
              .filter((entry): entry is SkillConfigEntry => Boolean(entry))
        : [];
    const entries = Array.isArray(parsed.entries)
        ? parsed.entries
              .map(parseEntry)
              .filter((entry): entry is SkillConfigEntry => Boolean(entry))
        : [];
    return { inherits, entries };
}

function resolveConfigPath(rawPath: string, baseDirectory: string, homeDirectory: string): string {
    if (rawPath === '~') return homeDirectory;
    if (rawPath.startsWith('~/')) return join(homeDirectory, rawPath.slice(2));
    return isAbsolute(rawPath) ? resolve(rawPath) : resolve(baseDirectory, rawPath);
}

/**
 * Composes an inherited `skills.json` filter with a child entry's `include_only`/`exclude` constraints so a child entry
 * can only narrow what its parent allowed (matching Antigravity's own `skills.json` semantics).
 */
function narrowSkillFilter(parent: SkillFilter, entry: SkillConfigEntry): SkillFilter {
    const exclude = new Set<string>([...(parent.exclude ?? []), ...(entry.exclude ?? [])]);
    let includeOnly: Set<string> | undefined;
    if (parent.includeOnly && entry.includeOnly) {
        const entryIncludeOnly = new Set(entry.includeOnly);
        includeOnly = new Set([...parent.includeOnly].filter((name) => entryIncludeOnly.has(name)));
    } else if (parent.includeOnly) {
        includeOnly = new Set(parent.includeOnly);
    } else if (entry.includeOnly) {
        includeOnly = new Set(entry.includeOnly);
    }
    if (includeOnly) {
        for (const excluded of exclude) includeOnly.delete(excluded);
    }
    return {
        ...(includeOnly !== undefined && { includeOnly }),
        ...(exclude.size > 0 && { exclude }),
    };
}

async function collectSkillsConfigRoots(
    configPath: string,
    baseDirectory: string,
    scope: 'global' | 'project',
    homeDirectory: string,
    filter: SkillFilter,
    visited: ReadonlySet<string>,
    depth: number,
    out: AgentActionDiscoveryRoot[],
): Promise<void> {
    if (depth > MAX_INHERIT_DEPTH) return;
    const resolvedConfig = resolve(configPath);
    if (visited.has(resolvedConfig)) return;

    let raw: string;
    try {
        raw = await readBoundedRegularFileText(resolvedConfig, MAX_SKILLS_CONFIG_BYTES);
    } catch {
        return;
    }

    const parsed = parseSkillsConfig(raw);
    if (!parsed) return;

    const nextVisited = new Set(visited);
    nextVisited.add(resolvedConfig);

    for (const inherited of parsed.inherits) {
        const inheritedPath = resolveConfigPath(inherited.path, baseDirectory, homeDirectory);
        // eslint-disable-next-line no-await-in-loop -- deterministic precedence across inherited configs
        await collectSkillsConfigRoots(
            inheritedPath,
            dirname(inheritedPath),
            scope,
            homeDirectory,
            narrowSkillFilter(filter, inherited),
            nextVisited,
            depth + 1,
            out,
        );
    }

    for (const entry of parsed.entries) {
        const entryFilter = narrowSkillFilter(filter, entry);
        out.push({
            directory: resolveConfigPath(entry.path, baseDirectory, homeDirectory),
            kind: 'skills',
            scope,
            ...(entryFilter.includeOnly !== undefined && { includeOnly: entryFilter.includeOnly }),
            ...(entryFilter.exclude !== undefined && { exclude: entryFilter.exclude }),
        });
    }
}

function parseJsonObject(raw: string): Record<string, unknown> | undefined {
    const cleaned = raw.replace(/^\u{FEFF}/u, '');
    const parsed: unknown = parseJsonc(cleaned);
    return isRecord(parsed) ? parsed : undefined;
}

async function readPluginEnabledOverrides(
    globalConfigDirectory: string,
): Promise<ReadonlyMap<string, boolean>> {
    const overrides = new Map<string, boolean>();
    let raw: string;
    try {
        raw = await readBoundedRegularFileText(
            join(globalConfigDirectory, 'config.json'),
            MAX_SKILLS_CONFIG_BYTES,
        );
    } catch {
        return overrides;
    }
    const parsed = parseJsonObject(raw);
    const plugins = parsed && isRecord(parsed.plugins) ? parsed.plugins : undefined;
    if (!plugins) return overrides;
    for (const [folder, entry] of Object.entries(plugins)) {
        if (isRecord(entry) && typeof entry.enabled === 'boolean')
            overrides.set(folder, entry.enabled);
    }
    return overrides;
}

async function readPluginManifest(
    pluginDirectory: string,
): Promise<Record<string, unknown> | undefined> {
    for (const relativePath of PLUGIN_MANIFEST_PATHS) {
        try {
            // eslint-disable-next-line no-await-in-loop -- manifest lookup stops at first matching filename
            const raw = await readBoundedRegularFileText(
                join(pluginDirectory, relativePath),
                MAX_SKILLS_CONFIG_BYTES,
            );
            const parsed = parseJsonObject(raw);
            if (parsed) return parsed;
        } catch {
            // Try the next manifest location.
        }
    }
    return undefined;
}

/**
 * Discovers skills bundled in installed Antigravity plugins (`~/.gemini/config/plugins/<name>/`). Precedent: T3 Code
 * `AntigravitySkills.ts`, Orca `antigravity-plugin-skill-sources.ts`.
 */
async function collectPluginSkillRoots(
    globalConfigDirectory: string,
    homeDirectory: string,
    out: AgentActionDiscoveryRoot[],
): Promise<void> {
    const pluginsDirectory = join(globalConfigDirectory, 'plugins');
    let entries: Dirent[];
    try {
        entries = await readdir(pluginsDirectory, { withFileTypes: true });
    } catch {
        return;
    }
    const enabledOverrides = await readPluginEnabledOverrides(globalConfigDirectory);
    const directories = entries
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
        .map((entry) => entry.name)
        .toSorted((left, right) => left.localeCompare(right))
        .slice(0, MAX_PLUGIN_DIRECTORIES);

    const manifests = await Promise.all(
        directories.map((folder) => readPluginManifest(join(pluginsDirectory, folder))),
    );

    for (const [index, folder] of directories.entries()) {
        const pluginDirectory = join(pluginsDirectory, folder);
        const manifest = manifests[index];
        const override = enabledOverrides.get(folder);
        const isDisabled = override === undefined ? manifest?.disabled === true : !override;
        if (isDisabled) continue;

        const seen = new Set<string>();
        const addDirectory = (directory: string) => {
            const normalized = resolve(directory);
            if (seen.has(normalized)) return;
            seen.add(normalized);
            out.push({ directory: normalized, kind: 'skills', scope: 'global' });
        };

        addDirectory(join(pluginDirectory, 'skills'));

        const schema = typeof manifest?.$schema === 'string' ? manifest.$schema : '';
        if (manifest && !schema.startsWith(AGENT_PLUGINS_SCHEMA_PREFIX)) {
            const declared =
                typeof manifest.skills === 'string'
                    ? [manifest.skills]
                    : readStringArray(manifest.skills);
            const items = declared ?? [];
            for (const item of items) {
                if (item.trim())
                    addDirectory(resolveConfigPath(item.trim(), pluginDirectory, homeDirectory));
            }
        }
    }
}

/**
 * Antigravity skill discovery: scans built-in, global, plugin, and workspace skill directories plus `skills.json`
 * manifests (`~/.gemini/config/skills.json`, `<workspace>/.agent/skills.json`, `<workspace>/.agents/skills.json`).
 * Precedence runs lowest-to-highest so workspace skills override global and built-in skills with the same name.
 * Precedent: T3 Code `AntigravitySkills.ts`, Orca `antigravity-plugin-skill-sources.ts`, PandaCode `roots.rs`.
 */
export const antigravityActionAdapter: AgentActionDiscoveryAdapter = {
    roots: (context, environment: AgentEnvironment) => {
        const stateDirectory = antigravityStateDirectory(environment);
        const globalConfigDirectory = join(environment.homeDirectory, '.gemini', 'config');
        return [
            {
                directory: join(stateDirectory, 'builtin', 'skills'),
                kind: 'skills',
                scope: 'global',
            },
            {
                directory: join(stateDirectory, 'skills'),
                kind: 'skills',
                scope: 'global',
            },
            {
                directory: join(environment.homeDirectory, '.gemini', 'antigravity', 'skills'),
                kind: 'skills',
                scope: 'global',
            },
            {
                directory: join(globalConfigDirectory, 'skills'),
                kind: 'skills',
                scope: 'global',
            },
            {
                directory: join(environment.homeDirectory, '.agents', 'skills'),
                kind: 'skills',
                scope: 'global',
            },
            ...projectDirectories(context).flatMap((directory) => [
                {
                    boundaryDirectory: context.projectRoot,
                    directory: join(directory, '_agents', 'skills'),
                    kind: 'skills' as const,
                    scope: 'project' as const,
                },
                {
                    boundaryDirectory: context.projectRoot,
                    directory: join(directory, '.agent', 'skills'),
                    kind: 'skills' as const,
                    scope: 'project' as const,
                },
                {
                    boundaryDirectory: context.projectRoot,
                    directory: join(directory, '.agents', 'skills'),
                    kind: 'skills' as const,
                    scope: 'project' as const,
                },
            ]),
        ];
    },
    extraRoots: async (context, environment: AgentEnvironment) => {
        const globalConfigDirectory = join(environment.homeDirectory, '.gemini', 'config');
        const roots: AgentActionDiscoveryRoot[] = [];
        await collectPluginSkillRoots(globalConfigDirectory, environment.homeDirectory, roots);
        await collectSkillsConfigRoots(
            join(globalConfigDirectory, 'skills.json'),
            globalConfigDirectory,
            'global',
            environment.homeDirectory,
            {},
            new Set(),
            0,
            roots,
        );
        for (const directory of projectDirectories(context)) {
            // eslint-disable-next-line no-await-in-loop -- preserve directory precedence order
            await collectSkillsConfigRoots(
                join(directory, '.agent', 'skills.json'),
                directory,
                'project',
                environment.homeDirectory,
                {},
                new Set(),
                0,
                roots,
            );
            // eslint-disable-next-line no-await-in-loop -- preserve directory precedence order
            await collectSkillsConfigRoots(
                join(directory, '.agents', 'skills.json'),
                directory,
                'project',
                environment.homeDirectory,
                {},
                new Set(),
                0,
                roots,
            );
        }
        return roots;
    },
    skillInvocation: (name) => `/${name}`,
};
