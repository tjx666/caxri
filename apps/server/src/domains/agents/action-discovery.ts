import { Buffer } from 'node:buffer';
import type { Dirent } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';

import type { AgentAction } from '@caxri/protocol';
import { agentActionSchema, requiresAgentActionArguments } from '@caxri/protocol';
import { mapWithConcurrency } from '@caxri/system';

import type { AgentActionDiscoveryAdapter, AgentActionDiscoveryRoot } from './contract';

const MAX_ACTION_FILE_BYTES = 64 * 1024;
const MAX_DISCOVERY_DEPTH = 8;
const MAX_DISCOVERY_ENTRIES = 1_024;
const MAX_DISCOVERED_ACTIONS = 256;

interface DiscoveryResult {
    actions: AgentAction[];
    /**
     * Skills marked `user-invocable: false`, kept apart from `actions` so no menu offers them; a reply naming one is
     * still recognized, and its file can still be read.
     */
    referenceOnly: AgentAction[];
    /**
     * The canonical file each discovered invocation came from, kept Server-side so the wire never carries a path.
     */
    files: Map<string, string>;
    partial: boolean;
}

interface Frontmatter {
    argumentHint?: string;
    description?: string;
    name?: string;
    userInvocable?: boolean;
}

const isInside = (root: string, target: string): boolean => {
    const suffix = relative(root, target);
    return suffix === '' || (!suffix.startsWith(`..${sep}`) && suffix !== '..');
};

const safeText = (value: unknown, maxLength: number): string | undefined => {
    if (typeof value !== 'string') return;
    const withoutControls = [...value]
        .map((character) => {
            const code = character.codePointAt(0)!;
            return code === 127 || code <= 31 ? ' ' : character;
        })
        .join('');
    const normalized = withoutControls.replaceAll(/\s+/gu, ' ').trim();
    if (!normalized) return;
    let bounded = '';
    for (const character of normalized) {
        if (bounded.length + character.length > maxLength) break;
        bounded += character;
    }
    return bounded;
};

const scalar = (raw: string): string => {
    const value = raw.trim();
    if (
        value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'")))
    ) {
        return value.slice(1, -1);
    }
    return value;
};

/**
 * Skill metadata is untrusted input. The picker needs only four scalar keys, so a small bounded parser avoids YAML
 * aliases, custom tags, and object graphs while still accepting the frontmatter emitted by both supported CLIs.
 */
function parseFrontmatter(source: string): Frontmatter {
    if (!source.startsWith('---')) return {};
    const end = source.indexOf('\n---', 3);
    if (end === -1) return {};
    const values = new Map<string, string>();
    const lines = source.slice(3, end).split('\n');
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        // An indented line belongs to the key above it (a nested map or a block scalar), never a top-level key.
        if (/^\s/u.test(line)) continue;
        const separator = line.indexOf(':');
        if (separator <= 0) continue;
        let value = line.slice(separator + 1).trim();
        /**
         * A block scalar (`description: |` or `>-`) keeps its text on the indented lines below. Reading only the
         * indicator showed `|` as a skill's description in the Chat composer's menu; `safeText` folds the joined
         * lines.
         */
        if (/^[|>][+-]?$/u.test(value)) {
            const block: string[] = [];
            while (index + 1 < lines.length && /^(?:\s|$)/u.test(lines[index + 1]))
                block.push(lines[++index].trim());
            value = block.join('\n');
        } else {
            value = scalar(value);
        }
        values.set(line.slice(0, separator).trim().toLowerCase(), value);
    }
    return {
        name: safeText(values.get('name'), 120),
        description: safeText(values.get('description'), 240),
        argumentHint: safeText(values.get('argument-hint'), 120),
        userInvocable: !values.has('user-invocable')
            ? undefined
            : values.get('user-invocable')?.toLowerCase() !== 'false',
    };
}

async function readMetadata(path: string): Promise<Frontmatter> {
    return parseFrontmatter(await readActionFile(path));
}

/**
 * Reads one discovered action file, bounded like discovery itself.
 */
export async function readActionFile(path: string): Promise<string> {
    const handle = await open(path, 'r');
    try {
        const stats = await handle.stat();
        if (!stats.isFile() || stats.size > MAX_ACTION_FILE_BYTES)
            throw new Error('Agent action metadata is not a bounded regular file');
        const buffer = Buffer.allocUnsafe(stats.size);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        return buffer.subarray(0, bytesRead).toString('utf8');
    } finally {
        await handle.close();
    }
}

const isValidName = (value: string | undefined): value is string =>
    Boolean(value && /^[\p{L}\p{N}][\p{L}\p{N}._:-]{0,119}$/u.test(value));

async function actionFromFile(
    path: string,
    relativePath: string,
    root: AgentActionDiscoveryRoot,
    adapter: AgentActionDiscoveryAdapter,
): Promise<{ action: AgentAction; userInvocable: boolean } | undefined> {
    const metadata = await readMetadata(path);
    const kind = root.kind === 'skills' ? 'skill' : 'command';
    const fallbackName =
        kind === 'skill'
            ? basename(dirname(path))
            : relativePath.slice(0, -extname(relativePath).length);
    const name = kind === 'skill' && isValidName(metadata.name) ? metadata.name : fallbackName;
    const invocation =
        kind === 'skill' ? adapter.skillInvocation(name) : adapter.commandInvocation?.(name);
    if (!invocation || !isValidName(invocation.slice(1).replaceAll('/', ':')))
        throw new Error('Agent action metadata produced an invalid invocation');
    const parsed = agentActionSchema.safeParse({
        invocation,
        kind,
        description: metadata.description,
        argumentHint: metadata.argumentHint,
        requiresArguments: requiresAgentActionArguments(metadata.argumentHint),
        source: root.scope,
    });
    if (!parsed.success) throw new Error('Agent action metadata failed the wire schema');
    // A command file has no model-only form; `user-invocable: false` there still hides it entirely.
    if (kind === 'command' && metadata.userInvocable === false) return;
    return { action: parsed.data, userInvocable: metadata.userInvocable !== false };
}

function isAllowedByRootFilter(name: string, root: AgentActionDiscoveryRoot): boolean {
    if (root.exclude?.has(name)) return false;
    if (root.includeOnly && !root.includeOnly.has(name)) return false;
    return true;
}

async function scanRoot(
    root: AgentActionDiscoveryRoot,
    adapter: AgentActionDiscoveryAdapter,
): Promise<DiscoveryResult> {
    let canonicalRoot: string;
    try {
        canonicalRoot = await realpath(root.directory);
    } catch (error) {
        /**
         * Optional provider roots commonly do not exist; absence is a complete empty result, not an error state.
         */
        const code =
            typeof error === 'object' && error && 'code' in error ? String(error.code) : undefined;
        return { actions: [], referenceOnly: [], files: new Map(), partial: code !== 'ENOENT' };
    }
    let canonicalBoundary: string | undefined;
    if (root.boundaryDirectory) {
        try {
            canonicalBoundary = await realpath(root.boundaryDirectory);
            if (!isInside(canonicalBoundary, canonicalRoot))
                return { actions: [], referenceOnly: [], files: new Map(), partial: true };
        } catch {
            return { actions: [], referenceOnly: [], files: new Map(), partial: true };
        }
    }
    /**
     * Entries are authorized against the Project boundary, not the narrower discovery root, so a skill symlinked from
     * elsewhere inside the same Project (e.g. a nested checkout) still resolves instead of being treated as an escape.
     */
    const containmentRoot = canonicalBoundary ?? canonicalRoot;
    const queue = [{ directory: canonicalRoot, depth: 0, relativeDirectory: '' }];
    const actions: AgentAction[] = [];
    const referenceOnly: AgentAction[] = [];
    const files = new Map<string, string>();
    const seenDirectories = new Set<string>();
    let visitedEntries = 0;
    let isPartial = false;
    while (queue.length > 0) {
        const current = queue.shift()!;
        if (seenDirectories.has(current.directory)) continue;
        seenDirectories.add(current.directory);
        let entries: Array<Dirent<string>>;
        try {
            // eslint-disable-next-line no-await-in-loop -- bounded breadth-first traversal preserves provider precedence
            entries = await readdir(current.directory, { withFileTypes: true });
        } catch {
            isPartial = true;
            continue;
        }
        const sortedEntries = entries.toSorted((left, right) =>
            left.name.localeCompare(right.name),
        );
        for (const entry of sortedEntries) {
            visitedEntries += 1;
            if (visitedEntries > MAX_DISCOVERY_ENTRIES)
                return { actions, referenceOnly, files, partial: true };
            const path = join(current.directory, entry.name);
            let canonicalPath: string | undefined;
            try {
                // eslint-disable-next-line no-await-in-loop -- every symlink target must be authorized before use
                canonicalPath = await realpath(path);
            } catch {
                isPartial = true;
            }
            if (canonicalPath && !isInside(containmentRoot, canonicalPath)) {
                isPartial = true;
            }
            if (canonicalPath && isInside(containmentRoot, canonicalPath)) {
                const relativePath = current.relativeDirectory
                    ? `${current.relativeDirectory}/${entry.name}`
                    : entry.name;
                const isActionFile =
                    root.kind === 'skills'
                        ? entry.name === 'SKILL.md'
                        : extname(entry.name).toLowerCase() === '.md';
                if (isActionFile) {
                    const isAllowed =
                        root.kind !== 'skills' ||
                        current.depth !== 0 ||
                        isAllowedByRootFilter(basename(canonicalRoot), root);
                    if (isAllowed) {
                        try {
                            // eslint-disable-next-line no-await-in-loop -- bounded reads keep deterministic precedence
                            const discovered = await actionFromFile(
                                canonicalPath,
                                relativePath,
                                root,
                                adapter,
                            );
                            if (discovered) {
                                const list = discovered.userInvocable ? actions : referenceOnly;
                                if (list.length < MAX_DISCOVERED_ACTIONS) {
                                    list.push(discovered.action);
                                    files.set(discovered.action.invocation, canonicalPath);
                                } else isPartial = true;
                            }
                        } catch {
                            isPartial = true;
                        }
                    }
                } else if (
                    current.depth < MAX_DISCOVERY_DEPTH &&
                    (entry.isDirectory() || entry.isSymbolicLink()) &&
                    (root.kind !== 'skills' ||
                        current.depth !== 0 ||
                        isAllowedByRootFilter(entry.name, root))
                ) {
                    queue.push({
                        directory: canonicalPath,
                        depth: current.depth + 1,
                        relativeDirectory: relativePath,
                    });
                }
            }
        }
    }
    return { actions, referenceOnly, files, partial: isPartial };
}

export async function discoverAgentActions(
    adapter: AgentActionDiscoveryAdapter,
    roots: AgentActionDiscoveryRoot[],
): Promise<DiscoveryResult> {
    const merged = new Map<string, AgentAction>();
    const referenceOnly = new Map<string, AgentAction>();
    const files = new Map<string, string>();
    let isPartial = false;
    // Scan global roots before project roots so project-scoped skills always win over global plugins/configs.
    const orderedRoots = [
        ...roots.filter((root) => root.scope === 'global'),
        ...roots.filter((root) => root.scope !== 'global'),
    ];
    const results = await mapWithConcurrency(orderedRoots, 4, (root) => scanRoot(root, adapter));
    for (const result of results) {
        isPartial ||= result.partial;
        // A later root overrides an earlier one, whichever of the two lists the same invocation lands in.
        for (const action of result.actions) {
            referenceOnly.delete(action.invocation);
            merged.set(action.invocation, action);
        }
        for (const action of result.referenceOnly) {
            merged.delete(action.invocation);
            referenceOnly.set(action.invocation, action);
        }
        for (const [invocation, file] of result.files) files.set(invocation, file);
    }
    const actions = merged.values().toArray();
    return {
        actions,
        referenceOnly: referenceOnly.values().toArray(),
        files,
        partial: isPartial || actions.length > MAX_DISCOVERED_ACTIONS,
    };
}

/**
 * How long a discovery scan answers later menu opens. The scan walks every skill and command root and reads each
 * frontmatter, which measured 0.5 s typically and 5 to 20 s when the disk is busy. A skill file created or edited
 * outside Caxri shows up within this window; Caxri itself never writes these files.
 */
export const ACTION_DISCOVERY_TTL_MS = 10_000;

/**
 * Bounds memory: one entry per (provider, cwd, Project root) a Chat has asked about recently.
 */
const MAX_CACHED_DISCOVERIES = 32;

interface Entry<Value> {
    at: number;
    /**
     * Identifies this scan so a failure removes only its own entry, never a newer one for the same key.
     */
    token: number;
    value: Promise<Value>;
}

/**
 * Remembers one discovery scan per key for {@link ACTION_DISCOVERY_TTL_MS} and shares an in-flight scan between
 * concurrent callers, so typing `/` repeatedly or several Chats opening their menus scan the disk once. A failed scan
 * is dropped at once rather than served again.
 */
export class ActionDiscoveryCache<Value> {
    private readonly entries = new Map<string, Entry<Value>>();
    private generation = 0;

    constructor(
        private readonly now: () => number = Date.now,
        private readonly ttlMs: number = ACTION_DISCOVERY_TTL_MS,
    ) {}

    private async run(key: string, token: number, load: () => Promise<Value>): Promise<Value> {
        try {
            return await load();
        } catch (error) {
            if (this.entries.get(key)?.token === token) this.entries.delete(key);
            throw error;
        }
    }

    get(key: string, load: () => Promise<Value>): Promise<Value> {
        const cached = this.entries.get(key);
        if (cached && this.now() - cached.at < this.ttlMs) return cached.value;
        const token = (this.generation += 1);
        const entry: Entry<Value> = { at: this.now(), token, value: this.run(key, token, load) };
        this.entries.delete(key);
        this.entries.set(key, entry);
        for (const oldest of this.entries.keys()) {
            if (this.entries.size <= MAX_CACHED_DISCOVERIES) break;
            this.entries.delete(oldest);
        }
        return entry.value;
    }

    clear(): void {
        this.entries.clear();
    }
}
