import type {
    AgentChatCommand,
    AgentChatItem,
    AgentChatModel,
    AgentChatPermission,
    AgentChatSnapshot,
    AgentChatUsage,
    AgentChatUsageLimit,
} from '@caxri/protocol';

import type { AntigravityGenerationUsage } from '../../../agents';
import { isRecord, stringField } from '../../chat-items';
import type { AcpToolCall } from '../acp/items';
import { acpCommands, acpConfigChoices, acpConfigValue, acpUsage } from '../acp/items';

/**
 * Antigravity's dialect of ACP (`agy acp`): the `model` and `thought_level` config options that carry the model and its
 * effort, its session modes, its plan artifact, its commands, its usage report, and its error/quota classification.
 * Tool presentation and checklist projection live in `./tools.ts`. Inputs are untrusted JSON.
 */

const ANTIGRAVITY_EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const ANTIGRAVITY_COLON_EFFORT = /^(.+):(none|low|medium|high|xhigh|max)$/iu;
const ANTIGRAVITY_HYPHEN_EFFORT = /^(.+)-(none|low|medium|high|xhigh|max)$/iu;

/**
 * Extracts each model family's supported thinking levels from `session/new` or `session/load`'s
 * `models.availableModels`. `agy acp` sends `thought_level` in `configOptions` only for whichever model is active right
 * now, so reading the flat `availableModels` catalog keeps Orchestrator and Claude from borrowing Gemini's levels (and
 * keeps Gemini's levels intact when another model is active). Precedent: Orca `antigravity-model-families.ts`, Paseo
 * `perModelThinkingOptions`.
 */
export function extractAntigravityModelEfforts(
    opened: unknown,
): ReadonlyMap<string, readonly string[]> {
    const modelsRecord = isRecord(opened) && isRecord(opened.models) ? opened.models : undefined;
    const available = Array.isArray(modelsRecord?.availableModels)
        ? modelsRecord.availableModels
        : [];
    const exactIds = new Set<string>();
    for (const entry of available) {
        if (!isRecord(entry)) continue;
        const id = stringField(entry.modelId);
        if (id) exactIds.add(id);
    }
    const effortsByModel = new Map<string, Set<string>>();
    for (const id of exactIds) {
        const colonMatch = ANTIGRAVITY_COLON_EFFORT.exec(id);
        if (colonMatch?.[1] && colonMatch[2]) {
            const base = colonMatch[1];
            const set = effortsByModel.get(base) ?? new Set<string>();
            set.add(colonMatch[2].toLowerCase());
            effortsByModel.set(base, set);
            continue;
        }
        const hyphenMatch = ANTIGRAVITY_HYPHEN_EFFORT.exec(id);
        if (hyphenMatch?.[1] && hyphenMatch[2] && !exactIds.has(hyphenMatch[1])) {
            const base = hyphenMatch[1];
            const set = effortsByModel.get(base) ?? new Set<string>();
            set.add(hyphenMatch[2].toLowerCase());
            effortsByModel.set(base, set);
            continue;
        }
        if (!effortsByModel.has(id)) effortsByModel.set(id, new Set<string>());
    }
    const result = new Map<string, readonly string[]>();
    for (const [id, set] of effortsByModel) {
        result.set(
            id,
            ANTIGRAVITY_EFFORT_ORDER.filter((level) => set.has(level)),
        );
    }
    return result;
}

/**
 * The models a `configOptions` list offers, each with its own thinking levels when `perModelEfforts` was learned from
 * `models.availableModels`, otherwise falling back to the active `thought_level` option.
 */
export function antigravityModels(
    configOptions: unknown,
    perModelEfforts?: ReadonlyMap<string, readonly string[]>,
): AgentChatModel[] {
    const activeModel = acpConfigValue(configOptions, 'model');
    const activeEfforts = acpConfigChoices(configOptions, 'thought_level').map(
        ({ value }) => value,
    );
    const current = acpConfigValue(configOptions, 'thought_level');
    const hasPerModel = Boolean(perModelEfforts && perModelEfforts.size > 0);
    return acpConfigChoices(configOptions, 'model').map(({ value, name }) => {
        let efforts: string[];
        if (hasPerModel) {
            if (value === activeModel && activeEfforts.length > 0) efforts = activeEfforts;
            else efforts = [...(perModelEfforts?.get(value) ?? [])];
        } else {
            efforts = activeEfforts;
        }
        const effortSet = new Set(efforts);
        const defaultEffort =
            current && (!hasPerModel || value === activeModel) && effortSet.has(current)
                ? current
                : undefined;
        return {
            id: value,
            displayName: name,
            efforts,
            ...(defaultEffort && { defaultEffort }),
        };
    });
}

/**
 * The model and effort a `configOptions` list (a `session/new`, `session/load`, or `session/set_config_option` result,
 * or a `config_option_update`) reports as current.
 */
export function antigravityConfigState(
    configOptions: unknown,
    perModelEfforts?: ReadonlyMap<string, readonly string[]>,
): Partial<AgentChatSnapshot> {
    const model = acpConfigValue(configOptions, 'model');
    const effort = acpConfigValue(configOptions, 'thought_level');
    const models = antigravityModels(configOptions, perModelEfforts);
    return {
        ...(model && { model }),
        ...(effort && { effort }),
        ...(models.length > 0 && { models }),
    };
}

const NATIVE_GOAL_DESCRIPTION = /^run until the specified goal is completely finished\.?$/iu;

/**
 * Control commands `agy acp` owns as turn-exclusive actions rather than steerable skills. `agy acp` sends only `{ name,
 * description }` in `available_commands_update` with no skill flag, so everything else is treated as a workflow skill
 * that can steer a running turn.
 */
const ANTIGRAVITY_CONTROL_COMMANDS = new Set(['compact', 'goal', 'usage', 'clear', 'reset']);

/**
 * Filters and tags Antigravity's `available_commands_update`: withholds `/logout` so a Chat command cannot wipe the
 * shared machine-wide sign-in, tags `/goal` as native only when unambiguous (a single `goal` command matching
 * Antigravity's built-in description), and marks non-control entries as `steerable`. Precedent: Orca
 * `antigravity-dialect.ts`.
 */
export function antigravityCommands(available: unknown): AgentChatCommand[] {
    const rawEntries = Array.isArray(available) ? available : [];
    const goalCount = rawEntries.filter(
        (entry) =>
            isRecord(entry) &&
            stringField(entry.name)?.replace(/^\//u, '').toLowerCase() === 'goal',
    ).length;
    return acpCommands(available)
        .filter((command) => command.name !== 'logout')
        .map((command) => {
            const isNativeGoal =
                goalCount === 1 &&
                command.name === 'goal' &&
                (!command.description || NATIVE_GOAL_DESCRIPTION.test(command.description.trim()));
            const isSteerable = !ANTIGRAVITY_CONTROL_COMMANDS.has(command.name);
            return {
                ...command,
                ...(isNativeGoal && { goal: true as const }),
                ...(isSteerable && { steerable: true as const }),
            };
        });
}

/**
 * How long Gemini's prompt cache is assumed to survive an idle Antigravity Chat, in minutes: the Gemini API's default
 * cache lifetime. Antigravity reports no expiry, so this is an estimate. It drives the composer's cache notice and idle
 * compaction (`agentChatIdleCompactionAt`), which fires at 54 minutes. A week of `agy` calls (December 2026) measured
 * by the gap since the previous call in the same conversation agrees: 91% of the context was still a cache hit after a
 * 45 to 54 minute gap, and only 47% after 54 to 65 minutes.
 *
 * @see https://ai.google.dev/gemini-api/docs/caching
 */
export const ANTIGRAVITY_CACHE_TTL_MINUTES = 60;

const AUTO_COMPACT_OVERRIDE_PATTERN = /^(\d+(?:\.\d+)?|\.\d+)([km%])?$/iu;

/**
 * Resolves `AGY_CLI_AUTO_COMPACT_OVERRIDE` (honored by `agy acp` 1.5.32+) into a token threshold strictly smaller than
 * `contextWindow`. Supports unsigned decimal counts, `K`/`M` shorthand, and `%` (matching `agy` 1.5.15+ syntax) using
 * exact `BigInt` decimal arithmetic and flooring to avoid IEEE-754 drift (such as `0.29M`). Returns `undefined` when
 * unset, malformed, non-positive, missing a window for `%`, or `>= contextWindow`.
 */
export function parseAntigravityAutoCompactOverride(
    raw: string | undefined,
    contextWindow: number | undefined,
): number | undefined {
    const trimmed = raw?.trim();
    if (!trimmed) return undefined;
    const match = AUTO_COMPACT_OVERRIDE_PATTERN.exec(trimmed);
    if (!match) return undefined;
    const numberText = match[1];
    const dot = numberText.indexOf('.');
    const integerPart = dot === -1 ? numberText : numberText.slice(0, dot);
    const fractionPart = dot === -1 ? '' : numberText.slice(dot + 1);
    const unit = match.at(2)?.toLowerCase();
    const digits = BigInt(integerPart + fractionPart);
    if (digits <= 0n) return undefined;
    const scale = 10n ** BigInt(fractionPart.length);
    let value: bigint;
    if (unit === '%') {
        if (contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0)
            return undefined;
        // Reject percentages over 100% (100% itself is also rejected below because it is not < contextWindow).
        if (digits > 100n * scale) return undefined;
        value = (digits * BigInt(Math.trunc(contextWindow))) / (100n * scale);
    } else {
        const multiplier = unit === 'k' ? 1_000n : unit === 'm' ? 1_000_000n : 1n;
        value = (digits * multiplier) / scale;
    }
    if (value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
    const tokens = Number(value);
    if (contextWindow !== undefined && contextWindow > 0 && tokens >= contextWindow)
        return undefined;
    return tokens;
}

/**
 * Codex-compatible `Cached input` / `New input` / `Output` rows derived from the newest `gen_metadata` entry when it
 * aligns with the reported context total. `New input` combines uncached input and cache writes; `output` already
 * includes thinking tokens. Omits the breakdown when the row is absent, empty, or stale (for example after `/compact`
 * or an auxiliary call whose token scale differs from `totalTokens`).
 */
export function antigravityUsageBreakdown(
    generation: AntigravityGenerationUsage | undefined,
    totalTokens: number,
): AgentChatUsage['breakdown'] {
    if (!generation || totalTokens <= 0) return undefined;
    const cached = Math.max(0, Math.trunc(generation.cacheRead));
    const fresh =
        Math.max(0, Math.trunc(generation.input)) + Math.max(0, Math.trunc(generation.cacheWrite));
    const output = Math.max(0, Math.trunc(generation.output));
    const prompt = cached + fresh;
    const total = prompt + output;
    if (total <= 0) return undefined;
    const tolerance = Math.max(200, Math.round(totalTokens * 0.15));
    const isMatchesPromptOnly = Math.abs(totalTokens - prompt) <= tolerance;
    const isMatchesPromptAndOutput = Math.abs(totalTokens - total) <= tolerance;
    if (!isMatchesPromptOnly && !isMatchesPromptAndOutput) return undefined;
    const rows = [
        { label: 'Cached input', tokens: cached },
        { label: 'New input', tokens: fresh },
        ...(isMatchesPromptAndOutput ? [{ label: 'Output', tokens: output }] : []),
    ].filter((row) => row.tokens > 0);
    return rows.length > 0 ? rows : undefined;
}

/**
 * Context usage: the latest `usage_update` (`context`) when `agy acp` sent one, which counts what the conversation
 * holds against the model's window, otherwise a `session/prompt` result's standard `usage.totalTokens`. When
 * `autoCompactOverride` (`AGY_CLI_AUTO_COMPACT_OVERRIDE`) resolves below the reported window, both `compactWindow` and
 * `autoCompactThreshold` reflect it so the meter, 85% pressure warning, and cache-notice floor match `agy`. When
 * `generation` aligns with the reported total, `breakdown` exposes `Cached input`, `New input`, and `Output`.
 */
export function antigravityUsage(
    result: unknown,
    context: { used: number; size: number } | undefined,
    respondedAt: number | null = Date.now(),
    autoCompactOverride?: string,
    generation?: AntigravityGenerationUsage,
    cacheTtlMinutes = ANTIGRAVITY_CACHE_TTL_MINUTES,
): AgentChatSnapshot['usage'] {
    const usage = isRecord(result) && isRecord(result.usage) ? result.usage : undefined;
    const base = acpUsage(
        context?.used ?? usage?.totalTokens,
        context?.size,
        cacheTtlMinutes,
        respondedAt,
    );
    if (!base) return undefined;
    const breakdown = antigravityUsageBreakdown(generation, base.totalTokens);
    const threshold = parseAntigravityAutoCompactOverride(autoCompactOverride, base.contextWindow);
    return {
        ...base,
        ...(breakdown && { breakdown }),
        ...(threshold !== undefined && {
            compactWindow: threshold,
            autoCompactThreshold: threshold,
        }),
    };
}

/**
 * `agy acp`'s session modes (`session/set_mode`), which carry both the Chat's permission level and its plan mode.
 * `--dangerously-skip-permissions` is a launch flag rather than a mode, so full access runs in `default`.
 */
export type AntigravityMode = 'default' | 'accept-edits' | 'auto' | 'plan';

/**
 * The session mode a Chat permission runs in: plan mode wins over the level, as it does in Antigravity's own TUI.
 */
export function antigravityMode(permission: AgentChatPermission): AntigravityMode {
    if (permission.planMode) return 'plan';
    switch (permission.permissionMode) {
        case 'ask': {
            return 'default';
        }
        case 'auto': {
            return 'auto';
        }
        case 'acceptEdits': {
            return 'accept-edits';
        }
        default: {
            return 'default';
        }
    }
}

/**
 * The Chat permission a reported session mode means. A process launched with full access asks nothing in any mode but
 * `plan`, so its level stays `fullAccess`; plan mode keeps the level the Chat returns to.
 */
export function antigravityPermission(
    modeId: string,
    current: AgentChatPermission,
    isFullAccess: boolean,
): AgentChatPermission | undefined {
    if (modeId === 'plan') return { ...current, planMode: true };
    const levels: Readonly<Record<string, AgentChatPermission['permissionMode']>> = {
        'default': 'ask',
        'accept-edits': 'acceptEdits',
        'auto': 'auto',
    };
    if (!(modeId in levels)) return undefined;
    return { permissionMode: isFullAccess ? 'fullAccess' : levels[modeId], planMode: false };
}

/**
 * The plan a finished `write_file` call proposes: in plan mode Antigravity writes its plan as an artifact whose
 * `ArtifactMetadata.RequestFeedback` asks the user to review it before it builds anything.
 */
export function antigravityProposedPlan(call: AcpToolCall): string | undefined {
    if (call.toolName !== 'write_file') return undefined;
    const metadata = isRecord(call.rawInput.ArtifactMetadata)
        ? call.rawInput.ArtifactMetadata
        : undefined;
    if (metadata?.RequestFeedback !== true) return undefined;
    const plan = stringField(call.rawInput.Content)?.trim();
    return plan === '' ? undefined : plan;
}

/**
 * Duration units as `time.Duration.String` and Antigravity reset notices print them (`d`, `h`, `m`, `s`, `ms`), `ms`
 * before `m` so `500ms` is not read as minutes.
 */
const GO_DURATION_UNIT_MS: Readonly<Record<string, number>> = {
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
};

/**
 * The milliseconds a duration such as `2h21m53s`, `1d 2h`, `2h 15m`, or `45.5s` spans, or undefined when it is not one.
 */
function goDurationMs(text: string): number | undefined {
    const compact = text.replaceAll(/\s+/gu, '');
    let total = 0;
    let matched = '';
    for (const [part, value, unit] of compact.matchAll(/(\d+(?:\.\d+)?)(ms|[dhms])/gu)) {
        total += Number(value) * (GO_DURATION_UNIT_MS[unit] ?? 0);
        matched += part;
    }
    return matched === compact && total > 0 ? Math.round(total) : undefined;
}

const CONTEXT_QUOTA_FALSE_POSITIVE = /\bcontext\s+(?:window|limit|length)\b/iu;
const CREDITS_EXHAUSTED =
    /ai credits balance(?: is too low)?|credits balance is too low|prepaid balance is insufficient/iu;
const QUOTA_EXHAUSTED =
    /exhausted your quota|exhausted your capacity|quota exhausted|quota reached|(?:5-hour|weekly|third-party|quota)\s+(?:third-party\s+)?(?:(?:usage|quota)\s+)?limit reached|usage limit has been reached|usage limit reached|out of quota|resource_exhausted/iu;

/**
 * The used-up limit a failed prompt reports when Antigravity refuses the turn on a used-up quota or exhausted prepaid
 * credits, rather than an outage, context-window overflow, or a rate limit it retries itself. Supports contiguous Go
 * durations (`2h21m53s`) and spaced/day resets (`1d 2h`, `after 45m`). Credits exhaustion carries no scheduled reset.
 */
export function antigravityUsageLimitError(
    message: string,
    now: number = Date.now(),
): AgentChatUsageLimit | undefined {
    if (CONTEXT_QUOTA_FALSE_POSITIVE.test(message)) return undefined;
    if (CREDITS_EXHAUSTED.test(message)) return { window: 'unknown' };
    if (!QUOTA_EXHAUSTED.test(message)) return undefined;
    const duration = /resets?\s+(?:in|after)\s+((?:\d+(?:\.\d+)?(?:ms|[dhms])\s*)+)/iu.exec(
        message,
    )?.[1];
    const resetsInMs = duration ? goDurationMs(duration.trim()) : undefined;
    return { window: 'unknown', ...(resetsInMs !== undefined && { resetsAt: now + resetsInMs }) };
}

const SOLE_WARNING_LINE = /^⚠\u{FE0F}?\s+(\S[\s\S]*)$/u;
/**
 * Automatic retry chunk `agy` 1.5+ emits while retrying an empty/malformed model reply; not a fatal turn failure.
 * Precedent: Orca `antigravity-dialect.ts`.
 */
const RETRY_WARNING_NOTICE = /^model produced invalid output\.?$/iu;
const FATAL_IN_BAND_ERROR =
    /\bNOT_FOUND\b.+\b404\b|Requested entity was not found|agent executor error:|failed to construct executor:|unknown model key|model not found|Unknown model ID:|plan model not specified|model is (?:not available|unavailable)|network issue connecting to the server|stream idle timeout|mediaresolve: request inline media budget exceeded|Unable to process input: the file or media data is empty, corrupted, or malformed|unavailable \(code 503\)|internal error|request failed \(code [45]\d\d\)|request failed with (?:status|empty body)|(?:\b(?:CANCELLED|UNKNOWN|INVALID_ARGUMENT|DEADLINE_EXCEEDED|NOT_FOUND|ALREADY_EXISTS|PERMISSION_DENIED|RESOURCE_EXHAUSTED|FAILED_PRECONDITION|ABORTED|OUT_OF_RANGE|UNIMPLEMENTED|INTERNAL|UNAVAILABLE|DATA_LOSS|UNAUTHENTICATED)|\b[45]\d\d)\s*\(code (?:[45]\d\d|[1-9]|1[0-6])\)|corrupted thought signature|stream was interrupted/iu;

/**
 * Whether a completed `/compact` turn was a no-op (`Nothing to compact`), so existing context usage stays intact
 * instead of being cleared. Precedent: Orca PR #73918.
 */
export function isAntigravityNoOpCompaction(turnItems: readonly AgentChatItem[]): boolean {
    return turnItems.some(
        (item) => item.type === 'agentMessage' && /\bnothing to compact\b/iu.test(item.text),
    );
}

/**
 * `agy acp` (1.5.20+) converts some fatal turn errors (404, network issues, unknown model key, quota) into a plain
 * `agent_message_chunk` framed as `\n⚠ <error>\n` and still resolves `session/prompt` with `end_turn`. Promotes a sole
 * warning reply unconditionally (excluding `agy`'s automatic retry notice), and a trailing warning after partial text
 * when it matches a fatal error pattern (or a quota error). Ordinary warnings followed by real text stay untouched.
 * Precedent: cmux `acpmux`, Orca `antigravity-dialect.ts`, T3 Code `AntigravityTurnOutcome.ts`.
 */
export function antigravityInBandError(turnItems: readonly AgentChatItem[]): string | undefined {
    const messages = turnItems.filter(
        (item): item is Extract<AgentChatItem, { type: 'agentMessage' }> =>
            item.type === 'agentMessage' && item.text.trim().length > 0,
    );
    const last = messages.at(-1);
    if (!last) return undefined;
    // Only consider the final item in the turn when it is the last message (a trailing reply after a warning is fine).
    const lastNonReasoning = turnItems.findLast(
        (item) => item.type !== 'reasoning' && item.type !== 'userMessage',
    );
    if (lastNonReasoning && lastNonReasoning.id !== last.id) return undefined;

    const trimmed = last.text.trim();
    const soleMatch = SOLE_WARNING_LINE.exec(trimmed);
    if (soleMatch?.[1]) {
        const errorText = soleMatch[1].trim();
        const firstNewline = errorText.indexOf('\n');
        const firstLine = firstNewline === -1 ? errorText : errorText.slice(0, firstNewline).trim();
        if (RETRY_WARNING_NOTICE.test(firstLine)) {
            if (firstNewline === -1) return undefined;
        } else if (
            messages.length === 1 ||
            (!trimmed.includes('\n') &&
                (FATAL_IN_BAND_ERROR.test(errorText) || antigravityUsageLimitError(errorText)))
        ) {
            return errorText;
        }
    }
    const lastNewline = trimmed.lastIndexOf('\n');
    if (lastNewline !== -1) {
        const trailingLine = trimmed.slice(lastNewline + 1);
        const trailingMatch = SOLE_WARNING_LINE.exec(trailingLine);
        if (trailingMatch?.[1] && !trailingLine.includes('`')) {
            const errorText = trailingMatch[1].trim();
            if (RETRY_WARNING_NOTICE.test(errorText)) return undefined;
            if (FATAL_IN_BAND_ERROR.test(errorText) || antigravityUsageLimitError(errorText)) {
                return errorText;
            }
        }
    }
    return undefined;
}

const UNKNOWN_MODEL_ID_ERROR = /(?:^|:\s*)Unknown model ID:\s*(\S+?)\.?$/u;

/**
 * Matches Antigravity's `Unknown model ID: <model>` rejection when a freshly started `agy acp` process receives a
 * partial model catalog, excluding internal `MODEL_PLACEHOLDER_*` enums. Precedent: Orca `antigravity-executor-error`.
 */
export function isAntigravityUnknownModelIdError(message: string, modelId: string): boolean {
    const reported = UNKNOWN_MODEL_ID_ERROR.exec(message.trim())?.[1];
    if (!reported || reported.startsWith('MODEL_PLACEHOLDER_')) return false;
    return (
        reported === modelId ||
        (reported.startsWith(`${modelId}-`) && reported.length > modelId.length + 1) ||
        (reported.startsWith(`${modelId}:`) && reported.length > modelId.length + 1)
    );
}

/**
 * The `_meta` that appends `instructions` to Antigravity's system prompt on `session/new` and `session/load`, when the
 * `initialize` result advertises `agentCapabilities._meta.antigravity.systemPrompt.append`. Verified on agy 1.5.14,
 * which then follows the appended text. Without that capability, or without instructions, the sessions open unchanged.
 */
export function antigravitySystemPromptMeta(
    initialized: Record<string, unknown>,
    instructions: string | undefined,
): Record<string, unknown> | undefined {
    if (!instructions) return undefined;
    const capabilities = isRecord(initialized.agentCapabilities)
        ? initialized.agentCapabilities
        : undefined;
    const meta = capabilities && isRecord(capabilities._meta) ? capabilities._meta : undefined;
    const antigravity = meta?.antigravity;
    const systemPrompt = isRecord(antigravity) ? antigravity.systemPrompt : undefined;
    if (!isRecord(systemPrompt) || systemPrompt.append !== true) return undefined;
    return { antigravity: { systemPrompt: { append: instructions } } };
}
