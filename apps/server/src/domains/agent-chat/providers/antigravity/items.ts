import type {
    AgentChatItem,
    AgentChatModel,
    AgentChatPermission,
    AgentChatSnapshot,
    AgentChatUsageLimit,
} from '@caxri/protocol';

import { isRecord, stringField } from '../../chat-items';
import type { AcpToolCall, AcpToolPresentation } from '../acp/items';
import {
    acpConfigChoices,
    acpConfigValue,
    acpContentText,
    acpToolSubject,
    acpUsage,
} from '../acp/items';

/**
 * Antigravity's dialect of ACP (`agy acp`): its tool names, the `model` and `thought_level` config options that carry
 * the model and its effort, its session modes, its plan artifact, and its usage report. Inputs are untrusted JSON.
 * Verified against `agy` 1.5.14.
 */

/**
 * Antigravity's own tool identifiers, which `agy acp` sends as a tool call's non-standard `name`, mapped to the tool
 * names every Chat surface already presents.
 */
const ANTIGRAVITY_TOOL_NAMES: Readonly<Record<string, string>> = {
    view_file: 'Read',
    read_file: 'Read',
    write_to_file: 'Write',
    write_file: 'Write',
    create_file: 'Write',
    replace_file_content: 'Edit',
    multi_replace_file_content: 'Edit',
    edit_file: 'Edit',
    list_dir: 'LS',
    run_command: 'Bash',
    grep_search: 'Grep',
    find_by_name: 'Glob',
    command_status: 'BashOutput',
    search_web: 'WebSearch',
    read_url_content: 'WebFetch',
    ask_question: 'AskUserQuestion',
};

/**
 * Antigravity names tool arguments in PascalCase (`CommandLine`, `AbsolutePath`).
 */
const ANTIGRAVITY_SUBJECT_FIELDS = [
    'CommandLine',
    'AbsolutePath',
    'TargetFile',
    'Path',
    'DirectoryPath',
    'SearchPath',
    'Pattern',
    'Query',
    'Url',
] as const;

/**
 * Maps an Antigravity tool identifier (`run_command`, `view_file`, ...) to the shared Chat tool name.
 */
export function antigravityToolName(rawName: string): string {
    return ANTIGRAVITY_TOOL_NAMES[rawName] ?? rawName;
}

/**
 * Placeholder `agy` emits when `run_command` exceeds `WaitMsBeforeAsync` and moves into its own background task
 * manager: the original tool call never updates again and completion arrives later as an internal system message.
 */
const BACKGROUND_TASK_NOTICE = /Tool is running as a background task with task id:/iu;

/**
 * Whether an `execute` tool call has already moved into `agy`'s asynchronous background task manager and therefore must
 * not hold the current turn open.
 */
export function isAntigravityBackgroundTaskCall(call: AcpToolCall): boolean {
    if (BACKGROUND_TASK_NOTICE.test(acpContentText(call.content))) return true;
    if (typeof call.rawOutput === 'string' && BACKGROUND_TASK_NOTICE.test(call.rawOutput))
        return true;
    if (isRecord(call.rawOutput)) {
        for (const value of Object.values(call.rawOutput)) {
            if (typeof value === 'string' && BACKGROUND_TASK_NOTICE.test(value)) return true;
        }
    }
    return false;
}

export const antigravityToolPresentation: AcpToolPresentation = {
    nameAndSubject: (call) => {
        const subject = acpToolSubject(call.rawInput, ANTIGRAVITY_SUBJECT_FIELDS);
        const name =
            (call.toolName ? antigravityToolName(call.toolName) : undefined) ??
            (call.title || call.kind);
        return { name, ...(subject && { subject }) };
    },
    /**
     * Antigravity titles a shell call with the command itself; the raw input carries it as `CommandLine`.
     */
    shellCommand: (call) => stringField(call.rawInput.CommandLine) ?? call.title,
    /**
     * A declined command goes back to `in_progress` and the turn ends without it, so only the Chat's own record of the
     * user's answer marks it declined.
     */
    isRejected: () => false,
};

/**
 * The models a `configOptions` list offers, each with the thinking levels its `thought_level` option lists. `agy acp`
 * also lists every model and level pair in `models`, which the picker would show as separate models.
 */
export function antigravityModels(configOptions: unknown): AgentChatModel[] {
    const efforts = acpConfigChoices(configOptions, 'thought_level').map(({ value }) => value);
    const current = acpConfigValue(configOptions, 'thought_level');
    const defaultEffort = current && efforts.includes(current) ? current : undefined;
    return acpConfigChoices(configOptions, 'model').map(({ value, name }) => ({
        id: value,
        displayName: name,
        efforts,
        ...(defaultEffort && { defaultEffort }),
    }));
}

/**
 * The model and effort a `configOptions` list (a `session/new`, `session/load`, or `session/set_config_option` result,
 * or a `config_option_update`) reports as current.
 */
export function antigravityConfigState(configOptions: unknown): Partial<AgentChatSnapshot> {
    const model = acpConfigValue(configOptions, 'model');
    const effort = acpConfigValue(configOptions, 'thought_level');
    const models = antigravityModels(configOptions);
    return {
        ...(model && { model }),
        ...(effort && { effort }),
        ...(models.length > 0 && { models }),
    };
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
const ANTIGRAVITY_CACHE_TTL_MINUTES = 60;

/**
 * Context usage: the latest `usage_update` (`context`) when `agy acp` sent one, which counts what the conversation
 * holds against the model's window, otherwise a `session/prompt` result's standard `usage.totalTokens`.
 */
export function antigravityUsage(
    result: unknown,
    context: { used: number; size: number } | undefined,
    respondedAt: number | null = Date.now(),
): AgentChatSnapshot['usage'] {
    const usage = isRecord(result) && isRecord(result.usage) ? result.usage : undefined;
    return acpUsage(
        context?.used ?? usage?.totalTokens,
        context?.size,
        ANTIGRAVITY_CACHE_TTL_MINUTES,
        respondedAt,
    );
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
 * Go duration units as `time.Duration.String` prints them, `ms` before `m` so `500ms` is not read as minutes.
 */
const GO_DURATION_UNIT_MS: Readonly<Record<string, number>> = {
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
};

/**
 * The milliseconds a Go duration such as `2h21m53s` or `45.5s` spans, or undefined when it is not one.
 */
function goDurationMs(text: string): number | undefined {
    let total = 0;
    let matched = '';
    for (const [part, value, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ms|[hms])/gu)) {
        total += Number(value) * (GO_DURATION_UNIT_MS[unit] ?? 0);
        matched += part;
    }
    return matched === text && total > 0 ? Math.round(total) : undefined;
}

/**
 * The used-up limit a failed prompt reports when Antigravity refuses the turn on a used-up quota, rather than an outage
 * or a rate limit it retries itself: its `You have exhausted your quota on this model.`, its subscription's `Individual
 * quota reached. Please upgrade your subscription to increase your limits. Resets in 2h21m53s.`, or the Gemini API's
 * `RESOURCE_EXHAUSTED`. The reset the message names (a Go duration from `now`) lets the Chat wait for it before `agy -p
 * /usage` names the window; undefined for any other failure.
 */
export function antigravityUsageLimitError(
    message: string,
    now: number = Date.now(),
): AgentChatUsageLimit | undefined {
    if (!/exhausted your quota|quota exhausted|quota reached|resource_exhausted/iu.test(message))
        return undefined;
    const duration = /resets in ((?:\d+(?:\.\d+)?(?:ms|[hms]))+)/iu.exec(message)?.[1];
    const resetsInMs = duration ? goDurationMs(duration) : undefined;
    return { window: 'unknown', ...(resetsInMs !== undefined && { resetsAt: now + resetsInMs }) };
}

const SOLE_WARNING_LINE = /^⚠\u{FE0F}?\s+(\S[\s\S]*)$/u;
const FATAL_IN_BAND_ERROR =
    /\bNOT_FOUND\b.+\b404\b|Requested entity was not found|agent executor error:|unknown model key|model not found|Unknown model ID:|plan model not specified|network issue connecting to the server|unavailable \(code 503\)|internal error/iu;

/**
 * `agy acp` (1.5.20+) converts some fatal turn errors (404, network issues, unknown model key, quota) into a plain
 * `agent_message_chunk` framed as `\n⚠ <error>\n` and still resolves `session/prompt` with `end_turn`. Promotes a sole
 * warning reply unconditionally, and a trailing warning after partial text when it matches a fatal error pattern (or a
 * quota error). Ordinary warnings followed by real text stay untouched. Precedent: cmux `acpmux`.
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
        if (
            messages.length === 1 ||
            (!trimmed.includes('\n') &&
                (FATAL_IN_BAND_ERROR.test(errorText) || antigravityUsageLimitError(errorText)))
        ) {
            return errorText;
        }
    }
    const lastNewline = trimmed.lastIndexOf('\n');
    if (lastNewline !== -1) {
        const trailingMatch = SOLE_WARNING_LINE.exec(trimmed.slice(lastNewline + 1));
        if (trailingMatch?.[1]) {
            const errorText = trailingMatch[1].trim();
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
