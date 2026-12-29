import { createCodexThroughputScanner } from '../../agents';
import { costOf } from '../pricing';
import type { ServiceTier } from '../record';
import { contextFloorK } from '../record';
import type { UsageTranscriptFiles } from '../scanner';
import type { ModelPriceLookup } from '../summary';
import { skillSlugFromFilePath, skillSlugsFromCommand } from './skill-detector';
import type { ConversationAnalysis, ConversationModelTiming } from './types';
import {
    createEmptyAnalysis,
    didStreamTranscriptLines,
    isRecord,
    nonNegativeNumber,
    parseJsonObject,
    parseTimestampMs,
    recordSkillUse,
    recordToolCall,
    recordToolResult,
    recordTtftSample,
    safeToolName,
    toolOutputByteLength,
} from './types';

interface CodexTotals {
    input: number;
    cached: number;
    cacheWrite: number;
    output: number;
    reasoning: number;
}

/**
 * Empirical retention window for Codex prompt caches when auth mode does not grant unlimited retention. Kept local to
 * `usage` to avoid importing `agent-chat`.
 */
const CODEX_CACHE_TTL_MINUTES = 30;
const CODEX_REPLAY_BURST_GAP_MS = 1_000;
const CODEX_CALL_TYPES = new Set([
    'function_call',
    'custom_tool_call',
    'local_shell_call',
    'web_search_call',
    'image_generation_call',
]);
const CODEX_OUTPUT_TYPES = new Set([
    'function_call_output',
    'custom_tool_call_output',
    'local_shell_call_output',
]);

function readCodexTotals(value: unknown): CodexTotals | undefined {
    if (!isRecord(value)) return undefined;
    return {
        input: nonNegativeNumber(value.input_tokens),
        cached: nonNegativeNumber(value.cached_input_tokens),
        cacheWrite: nonNegativeNumber(value.cache_write_input_tokens),
        output: nonNegativeNumber(value.output_tokens),
        reasoning: nonNegativeNumber(value.reasoning_output_tokens),
    };
}

function hasSameCodexTotals(left: CodexTotals, right: CodexTotals): boolean {
    return (
        left.input === right.input &&
        left.cached === right.cached &&
        left.cacheWrite === right.cacheWrite &&
        left.output === right.output &&
        left.reasoning === right.reasoning
    );
}

function codexServiceTier(value: unknown): ServiceTier | undefined {
    if (value === 'priority' || value === 'fast') return 'priority';
    if (value === 'flex') return 'flex';
    return undefined;
}

/**
 * Normalizes Codex split `namespace` + `name` tool identifiers (`functions` + `exec` -> `functions.exec`) without
 * doubling a name that already carries its namespace prefix.
 */
export function normalizeCodexToolName(payload: Record<string, unknown>): string {
    const rawNamespace = typeof payload.namespace === 'string' ? payload.namespace.trim() : '';
    const rawName = typeof payload.name === 'string' ? payload.name.trim() : '';
    if (rawNamespace && rawName) {
        const combined = rawName.startsWith(`${rawNamespace}.`)
            ? rawName
            : `${rawNamespace}.${rawName}`;
        return safeToolName(combined);
    }
    return safeToolName(rawName || payload.type);
}

function detectCodexSkill(analysis: ConversationAnalysis, payload: Record<string, unknown>): void {
    const argumentsObject =
        typeof payload.arguments === 'string'
            ? parseJsonObject(payload.arguments)
            : isRecord(payload.arguments)
              ? payload.arguments
              : isRecord(payload.input)
                ? payload.input
                : undefined;
    const candidates = argumentsObject ?? payload;
    for (const key of ['file_path', 'path', 'filename']) {
        if (typeof candidates[key] === 'string')
            recordSkillUse(analysis, skillSlugFromFilePath(candidates[key]));
    }
    const rawCommand = candidates.cmd ?? candidates.command ?? candidates.script;
    const commandText = Array.isArray(rawCommand)
        ? rawCommand.filter((item): item is string => typeof item === 'string').join(' ')
        : typeof rawCommand === 'string'
          ? rawCommand
          : typeof payload.input === 'string'
            ? payload.input
            : undefined;
    if (commandText) {
        for (const slug of skillSlugsFromCommand(commandText)) recordSkillUse(analysis, slug);
    }
}

function isCodexOutputFailed(payload: Record<string, unknown>): boolean {
    if (payload.is_error === true) return true;
    const output = payload.output;
    if (isRecord(output) && typeof output.exit_code === 'number' && output.exit_code !== 0)
        return true;
    const text =
        typeof output === 'string'
            ? output
            : isRecord(output) && typeof output.output === 'string'
              ? output.output
              : '';
    if (!text) return false;
    return (
        /^Process exited with code [1-9]\d*/mu.test(text) || /^Exit code:\s*[1-9]\d*/imu.test(text)
    );
}

/**
 * Analyzes a Codex conversation across its reverted-rollout chain (oldest first) for per-request cache points, TPS,
 * turn-level TTFT attributed to the active model, loops, split-namespace tool calls, output bytes, and skills.
 */
export async function analyzeCodexConversation(
    files: UsageTranscriptFiles,
    priceOf: ModelPriceLookup,
    options?: { codexCacheForever?: boolean },
): Promise<ConversationAnalysis> {
    const isForeverCache = options?.codexCacheForever === true;
    const analysis = createEmptyAnalysis('codex', {
        isToolDataAvailable: true,
        isOutputBytesAvailable: true,
        isPerRequestCacheAvailable: true,
        isTpsAvailable: true,
        isTtftAvailable: true,
    });
    analysis.defaultCacheTtl = isForeverCache
        ? { kind: 'unlimited' }
        : { kind: 'estimated', minutes: CODEX_CACHE_TTL_MINUTES };
    const scanner = createCodexThroughputScanner();
    const timingsByKey = new Map<string, ConversationModelTiming>();
    let model = 'unknown';
    let serviceTier: ServiceTier | undefined;
    let previousTotals: CodexTotals | undefined;
    const replayState: { mode: 'none' | 'undecided' | 'skipping' } = { mode: 'none' };
    let forkedAt: number | undefined;
    let lastReplayAt = 0;
    let heldTokenEvent:
        | {
              at: number;
              totals: CodexTotals;
              last?: CodexTotals;
              model: string;
              serviceTier?: ServiceTier;
          }
        | undefined;
    let isPendingCompaction = false;
    let activeLoopIndex: number | undefined;
    const callNames = new Map<string, string>();
    const sink = {
        turnStarted: () => {},
        turnTimeToFirstToken: (ms: number) => recordTtftSample(analysis, model, ms),
        response: (sample: {
            key: string;
            model?: string;
            outputTokens: number;
            durationMs: number;
        }) => {
            const trimmedModel = sample.model?.trim();
            timingsByKey.set(sample.key, {
                model: trimmedModel && trimmedModel.length > 0 ? trimmedModel : model,
                outputTokens: sample.outputTokens,
                durationMs: sample.durationMs,
            });
        },
    };

    const touchLoop = (at: number | undefined) => {
        if (activeLoopIndex === undefined || at === undefined) return;
        const loop = analysis.loops.at(activeLoopIndex);
        if (!loop) return;
        if (at > loop.endedAt) loop.endedAt = at;
        loop.durationMs = Math.max(0, loop.endedAt - loop.startedAt);
    };

    const recordTokenEvent = (
        event: {
            at: number;
            totals: CodexTotals;
            last?: CodexTotals;
            model: string;
            serviceTier?: ServiceTier;
        },
        isContinuation: boolean,
    ) => {
        const base = previousTotals;
        previousTotals = event.totals;
        const hasAdvanced = !base || !hasSameCodexTotals(base, event.totals);
        if (!hasAdvanced) return;
        let delta: (key: keyof CodexTotals) => number;
        if (event.last) {
            delta = (key) => event.last![key];
        } else {
            if (!base && isContinuation) return;
            if (base && (event.totals.input < base.input || event.totals.output < base.output))
                return;
            delta = (key) => event.totals[key] - (base?.[key] ?? 0);
        }
        const cacheRead = Math.max(0, delta('cached'));
        const input = Math.max(0, delta('input') - cacheRead);
        const cacheWrite = Math.max(0, delta('cacheWrite'));
        const output = Math.max(0, delta('output'));
        const reasoning = Math.max(0, delta('reasoning'));
        const prompt = input + cacheRead + cacheWrite;
        if (prompt === 0 && output === 0) return;
        analysis.peakContextTokens = Math.max(analysis.peakContextTokens, prompt);
        const floorK = contextFloorK(
            event.last && event.last.input > 0 ? event.last.input : prompt,
        );
        analysis.requests.push({
            at: event.at,
            model: event.model,
            input,
            cacheRead,
            cacheWrite,
            cacheWrite1h: 0,
            output,
            afterCompaction: isPendingCompaction,
            ...(!isForeverCache && {
                cacheTtlMinutes: CODEX_CACHE_TTL_MINUTES,
                cacheTtlSource: 'estimated' as const,
            }),
            contextFloorK: floorK,
            ...(event.serviceTier && { serviceTier: event.serviceTier }),
            ...(activeLoopIndex !== undefined && { loopLocalIndex: activeLoopIndex }),
        });
        isPendingCompaction = false;
        if (activeLoopIndex !== undefined) {
            const loop = analysis.loops.at(activeLoopIndex);
            if (loop) {
                loop.tokens += prompt + output;
                loop.steps += 1;
                loop.model = event.model;
                const price = priceOf(event.model);
                if (price) {
                    loop.costUsd += costOf(
                        { input, output, cacheRead, cacheWrite, cacheWrite1h: 0, reasoning },
                        price,
                        { contextFloorK: floorK, serviceTier: event.serviceTier },
                    );
                }
            }
        }
    };

    const chain = [...files.earlier, files.main];
    for (const [chainIndex, location] of chain.entries()) {
        const isContinuation = chainIndex > 0;
        // eslint-disable-next-line no-await-in-loop -- rollouts must replay strictly oldest to newest
        await didStreamTranscriptLines(location, (line) => {
            scanner.scanLine(line, sink);
            const entry = parseJsonObject(line);
            if (!entry) return;
            const at = parseTimestampMs(entry.timestamp);
            const payload = isRecord(entry.payload) ? entry.payload : undefined;
            if (!payload) return;
            if (entry.type === 'session_meta') {
                if (
                    !previousTotals &&
                    replayState.mode === 'none' &&
                    typeof payload.forked_from_id === 'string' &&
                    payload.forked_from_id
                ) {
                    replayState.mode = 'undecided';
                    forkedAt = at;
                }
                return;
            }
            if (entry.type === 'turn_context') {
                if (typeof payload.model === 'string' && payload.model.trim())
                    model = payload.model.trim().slice(0, 200);
                return;
            }
            if (entry.type === 'compacted') {
                analysis.compactions += 1;
                isPendingCompaction = true;
                touchLoop(at);
                return;
            }
            if (entry.type === 'event_msg') {
                switch (payload.type) {
                    case 'task_started': {
                        if (at !== undefined) {
                            analysis.loops.push({
                                startedAt: at,
                                endedAt: at,
                                durationMs: 0,
                                steps: 0,
                                toolCalls: 0,
                                tokens: 0,
                                costUsd: 0,
                                model,
                            });
                            activeLoopIndex = analysis.loops.length - 1;
                        }
                        break;
                    }
                    case 'task_complete':
                    case 'turn_aborted': {
                        touchLoop(at);
                        activeLoopIndex = undefined;
                        break;
                    }
                    case 'context_compacted': {
                        analysis.compactions += 1;
                        isPendingCompaction = true;
                        touchLoop(at);
                        break;
                    }
                    case 'thread_settings_applied': {
                        const settings = isRecord(payload.thread_settings)
                            ? payload.thread_settings
                            : undefined;
                        if (settings && typeof settings.model === 'string' && settings.model.trim())
                            model = settings.model.trim().slice(0, 200);
                        const tier = settings ? codexServiceTier(settings.service_tier) : undefined;
                        if (tier !== undefined) serviceTier = tier;
                        break;
                    }
                    case 'token_count': {
                        if (at === undefined) break;
                        touchLoop(at);
                        const info = isRecord(payload.info) ? payload.info : undefined;
                        const totals = readCodexTotals(info?.total_token_usage);
                        if (!totals) break;
                        const event = {
                            at,
                            totals,
                            last: readCodexTotals(info?.last_token_usage),
                            model,
                            ...(serviceTier && { serviceTier }),
                        };
                        if (replayState.mode === 'undecided') {
                            if (
                                !heldTokenEvent &&
                                forkedAt !== undefined &&
                                at - forkedAt <= CODEX_REPLAY_BURST_GAP_MS
                            ) {
                                previousTotals = totals;
                                lastReplayAt = at;
                                replayState.mode = 'skipping';
                                break;
                            }
                            if (!heldTokenEvent) {
                                heldTokenEvent = event;
                                break;
                            }
                            if (hasSameCodexTotals(totals, heldTokenEvent.totals)) break;
                            if (at - heldTokenEvent.at <= CODEX_REPLAY_BURST_GAP_MS) {
                                lastReplayAt = heldTokenEvent.at;
                                heldTokenEvent = undefined;
                                replayState.mode = 'skipping';
                            } else {
                                replayState.mode = 'none';
                                const pending = heldTokenEvent;
                                heldTokenEvent = undefined;
                                recordTokenEvent(pending, isContinuation);
                            }
                        }
                        if (replayState.mode === 'skipping') {
                            if (at - lastReplayAt <= CODEX_REPLAY_BURST_GAP_MS) {
                                previousTotals = totals;
                                lastReplayAt = at;
                                break;
                            }
                            replayState.mode = 'none';
                        }
                        recordTokenEvent(event, isContinuation);
                        break;
                    }
                    default:
                }
                return;
            }
            if (entry.type === 'response_item') {
                touchLoop(at);
                const itemType = typeof payload.type === 'string' ? payload.type : '';
                if (CODEX_CALL_TYPES.has(itemType)) {
                    const name = normalizeCodexToolName(payload);
                    if (typeof payload.call_id === 'string') callNames.set(payload.call_id, name);
                    recordToolCall(analysis, name);
                    detectCodexSkill(analysis, payload);
                    if (activeLoopIndex !== undefined) {
                        const loop = analysis.loops.at(activeLoopIndex);
                        if (loop) loop.toolCalls += 1;
                    }
                } else if (CODEX_OUTPUT_TYPES.has(itemType)) {
                    const callId =
                        typeof payload.call_id === 'string' ? payload.call_id : undefined;
                    const name = (callId ? callNames.get(callId) : undefined) ?? 'unknown';
                    recordToolResult(analysis, name, {
                        failed: isCodexOutputFailed(payload),
                        outputBytes: toolOutputByteLength(payload.output),
                    });
                }
            }
        });
        if (heldTokenEvent && replayState.mode === 'undecided') {
            replayState.mode = 'none';
            const pending = heldTokenEvent;
            heldTokenEvent = undefined;
            recordTokenEvent(pending, isContinuation);
        }
    }

    analysis.timings.push(...timingsByKey.values());
    return analysis;
}
