import { costOf } from '../pricing';
import { contextFloorK, NATIVE_COST_TICKS_PER_USD } from '../record';
import type { UsageTranscriptFiles } from '../scanner';
import type { ModelPriceLookup } from '../summary';
import { skillSlugFromFilePath, skillSlugsFromCommand } from './skill-detector';
import type { ConversationAnalysis } from './types';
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
    safeToolName,
    toolOutputByteLength,
} from './types';

/**
 * Estimated retention window for Grok Build prompt caches. Kept local to `usage` to avoid importing `agent-chat`.
 */
const GROK_CACHE_TTL_MINUTES = 60;

const GROK_COMPACTION_EVENTS = new Set([
    'auto_compact_completed',
    'context_compacted',
    'compact_completed',
]);

function detectGrokSkill(analysis: ConversationAnalysis, update: Record<string, unknown>): void {
    const rawInput = isRecord(update.rawInput)
        ? update.rawInput
        : isRecord(update.arguments)
          ? update.arguments
          : undefined;
    if (!rawInput) return;
    for (const key of ['file_path', 'path', 'filename']) {
        if (typeof rawInput[key] === 'string')
            recordSkillUse(analysis, skillSlugFromFilePath(rawInput[key]));
    }
    if (typeof rawInput.command === 'string') {
        for (const slug of skillSlugsFromCommand(rawInput.command)) recordSkillUse(analysis, slug);
    }
}

function grokToolName(update: Record<string, unknown>): string {
    return safeToolName(update.name ?? update.toolName ?? update.kind ?? update.title);
}

/**
 * Analyzes a Grok Build `updates.jsonl` transcript. Grok records per-prompt turn aggregates rather than per-request
 * stream boundaries, so TPS, TTFT, and per-request cache breaks are honestly marked unavailable while peak context
 * (`_meta.totalTokens`), compaction events, tool calls/bytes/failures, skills, and loops are extracted.
 */
export async function analyzeGrokConversation(
    files: UsageTranscriptFiles,
    priceOf: ModelPriceLookup,
): Promise<ConversationAnalysis> {
    const analysis = createEmptyAnalysis('grok', {
        isToolDataAvailable: true,
        isOutputBytesAvailable: true,
        isPerRequestCacheAvailable: false,
        isTpsAvailable: false,
        isTtftAvailable: false,
    });
    analysis.defaultCacheTtl = { kind: 'estimated', minutes: GROK_CACHE_TTL_MINUTES };
    const seenToolCalls = new Map<string, string>();
    const countedToolFailures = new Set<string>();
    const countedToolBytes = new Map<string, number>();
    const seenPrompts = new Set<string>();
    let activeLoopIndex: number | undefined;
    let isCollectingUserMessage = false;

    const ensureLoop = (at: number): number => {
        if (activeLoopIndex !== undefined) return activeLoopIndex;
        analysis.loops.push({
            startedAt: at,
            endedAt: at,
            durationMs: 0,
            steps: 0,
            toolCalls: 0,
            tokens: 0,
            costUsd: 0,
        });
        activeLoopIndex = analysis.loops.length - 1;
        return activeLoopIndex;
    };

    const touchLoop = (at: number) => {
        if (activeLoopIndex === undefined) return;
        const loop = analysis.loops.at(activeLoopIndex);
        if (!loop) return;
        if (at > loop.endedAt) loop.endedAt = at;
        loop.durationMs = Math.max(0, loop.endedAt - loop.startedAt);
    };

    await didStreamTranscriptLines(files.main, (line) => {
        const row = parseJsonObject(line);
        if (!row) return;
        const at = parseTimestampMs(row.timestamp);
        const parameters = isRecord(row.params) ? row.params : undefined;
        const update = parameters && isRecord(parameters.update) ? parameters.update : undefined;
        if (!update) return;

        const meta = isRecord(update._meta)
            ? update._meta
            : isRecord(row._meta)
              ? row._meta
              : undefined;
        if (meta && typeof meta.totalTokens === 'number' && Number.isFinite(meta.totalTokens)) {
            analysis.peakContextTokens = Math.max(
                analysis.peakContextTokens,
                Math.round(meta.totalTokens),
            );
        }

        const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
        if (GROK_COMPACTION_EVENTS.has(kind)) {
            analysis.compactions += 1;
            if (at !== undefined) touchLoop(at);
            return;
        }
        if (kind === 'user_message_chunk') {
            if (!isCollectingUserMessage && at !== undefined) {
                activeLoopIndex = undefined;
                ensureLoop(at);
                isCollectingUserMessage = true;
            } else if (at !== undefined) {
                touchLoop(at);
            }
            return;
        }
        if (kind === 'tool_call') {
            isCollectingUserMessage = false;
            if (at !== undefined) touchLoop(at);
            const callId =
                typeof update.toolCallId === 'string' && update.toolCallId
                    ? update.toolCallId
                    : undefined;
            if (callId && seenToolCalls.has(callId)) return;
            const name = grokToolName(update);
            if (callId) seenToolCalls.set(callId, name);
            recordToolCall(analysis, name);
            detectGrokSkill(analysis, update);
            if (activeLoopIndex !== undefined) {
                const loop = analysis.loops.at(activeLoopIndex);
                if (loop) {
                    loop.toolCalls += 1;
                    loop.steps += 1;
                }
            }
            return;
        }
        if (kind === 'tool_call_update') {
            isCollectingUserMessage = false;
            if (at !== undefined) touchLoop(at);
            const callId =
                typeof update.toolCallId === 'string' && update.toolCallId
                    ? update.toolCallId
                    : undefined;
            const name = (callId ? seenToolCalls.get(callId) : undefined) ?? grokToolName(update);
            const isFailed = update.status === 'failed' || update.status === 'error';
            const outputBytes = toolOutputByteLength(update.rawOutput ?? update.content);
            if (callId) {
                const previousBytes = countedToolBytes.get(callId) ?? 0;
                const extraBytes = Math.max(0, outputBytes - previousBytes);
                if (extraBytes > 0) countedToolBytes.set(callId, outputBytes);
                const isReportFailure = isFailed && !countedToolFailures.has(callId);
                if (isReportFailure) countedToolFailures.add(callId);
                if (isReportFailure || extraBytes > 0)
                    recordToolResult(analysis, name, {
                        failed: isReportFailure,
                        outputBytes: extraBytes,
                    });
            } else if (isFailed || outputBytes > 0) {
                recordToolResult(analysis, name, { failed: isFailed, outputBytes });
            }
            return;
        }
        if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
            isCollectingUserMessage = false;
            if (at !== undefined) touchLoop(at);
            return;
        }
        if (kind === 'turn_completed') {
            isCollectingUserMessage = false;
            const promptId = typeof update.prompt_id === 'string' ? update.prompt_id : undefined;
            if (promptId) {
                if (seenPrompts.has(promptId)) return;
                seenPrompts.add(promptId);
            }
            const loopIndex = at === undefined ? activeLoopIndex : ensureLoop(at);
            if (at !== undefined) touchLoop(at);
            const usage = isRecord(update.usage) ? update.usage : undefined;
            const byModel = usage && isRecord(usage.modelUsage) ? usage.modelUsage : undefined;
            const entries = byModel
                ? Object.entries(byModel)
                : usage
                  ? [['unknown', usage] as [string, unknown]]
                  : [];
            const loop = loopIndex === undefined ? undefined : analysis.loops[loopIndex];
            for (const [rawModel, rawValue] of entries) {
                if (!isRecord(rawValue)) continue;
                const model = rawModel.slice(0, 200) || 'unknown';
                const inputTokens = nonNegativeNumber(rawValue.inputTokens);
                const cacheRead = nonNegativeNumber(rawValue.cachedReadTokens);
                const cacheWrite = nonNegativeNumber(rawValue.cacheCreationTokens);
                const output = nonNegativeNumber(rawValue.outputTokens);
                const reasoning = nonNegativeNumber(rawValue.reasoningTokens);
                const input = Math.max(0, inputTokens - cacheRead - cacheWrite);
                const calls = Math.max(1, nonNegativeNumber(rawValue.modelCalls));
                analysis.peakContextTokens = Math.max(
                    analysis.peakContextTokens,
                    Math.round(inputTokens / calls),
                );
                if (loop) {
                    loop.tokens += input + cacheRead + cacheWrite + output;
                    loop.model = model;
                    const ticks = rawValue.costUsdTicks;
                    if (typeof ticks === 'number' && Number.isFinite(ticks) && ticks >= 0) {
                        loop.costUsd += ticks / NATIVE_COST_TICKS_PER_USD;
                    } else {
                        const price = priceOf(model);
                        if (price) {
                            loop.costUsd += costOf(
                                {
                                    input,
                                    output,
                                    cacheRead,
                                    cacheWrite,
                                    cacheWrite1h: 0,
                                    reasoning,
                                },
                                price,
                                { contextFloorK: contextFloorK(inputTokens / calls) },
                            );
                        }
                    }
                }
            }
            activeLoopIndex = undefined;
        }
    });

    return analysis;
}
