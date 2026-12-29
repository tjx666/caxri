import { createClaudeThroughputScanner } from '../../agents';
import { costOf } from '../pricing';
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
    safeToolName,
    toolOutputByteLength,
} from './types';

interface ClaudeMessageState {
    at: number;
    model: string;
    input: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite1h: number;
    output: number;
    afterCompaction: boolean;
    cacheTtlMinutes?: number;
    loopLocalIndex?: number;
}

function isClaudePromptLine(entry: Record<string, unknown>): boolean {
    if (entry.isMeta === true || entry.isCompactSummary === true) return false;
    const message = isRecord(entry.message) ? entry.message : undefined;
    const content = message?.content;
    if (typeof content === 'string') return true;
    return (
        Array.isArray(content) &&
        content.every((block) => !isRecord(block) || block.type !== 'tool_result')
    );
}

function detectClaudeSkill(
    analysis: ConversationAnalysis,
    name: string,
    input: Record<string, unknown> | undefined,
): void {
    if (!input) return;
    if (name === 'Skill') {
        const raw = input.skill ?? input.name;
        if (typeof raw === 'string') {
            // Normalize without retaining paths or free-form arguments.
            const cleaned = raw.trim().replace(/^[$@]/u, '');
            if (cleaned !== '.' && cleaned !== '..' && /^[\w.:/@-]{1,80}$/u.test(cleaned))
                recordSkillUse(analysis, cleaned);
        }
        return;
    }
    if (name === 'Read' || name === 'read_file') {
        recordSkillUse(analysis, skillSlugFromFilePath(input.file_path ?? input.path));
        return;
    }
    if (name === 'Bash' || name === 'shell') {
        for (const slug of skillSlugsFromCommand(input.command)) recordSkillUse(analysis, slug);
    }
}

/**
 * Analyzes one Claude Code conversation (main transcript plus subagent side files) into content-free per-request cache
 * points, per-model TPS timings, loop boundaries, tool calls/failures/output bytes, and invoked skill slugs. Claude
 * transcripts do not record TTFT, so `isTtftAvailable` stays false.
 */
export async function analyzeClaudeConversation(
    files: UsageTranscriptFiles,
    priceOf: ModelPriceLookup,
): Promise<ConversationAnalysis> {
    const analysis = createEmptyAnalysis('claude', {
        isToolDataAvailable: true,
        isOutputBytesAvailable: true,
        isPerRequestCacheAvailable: true,
        isTpsAvailable: true,
        isTtftAvailable: false,
    });
    const scanner = createClaudeThroughputScanner();
    const timingsByKey = new Map<string, ConversationModelTiming>();
    const sink = {
        turnStarted: () => {},
        turnTimeToFirstToken: () => {},
        response: (sample: {
            key: string;
            model?: string;
            outputTokens: number;
            durationMs: number;
        }) => {
            const trimmedModel = sample.model?.trim();
            timingsByKey.set(sample.key, {
                model: trimmedModel && trimmedModel.length > 0 ? trimmedModel : 'unknown',
                outputTokens: sample.outputTokens,
                durationMs: sample.durationMs,
            });
        },
    };

    const messages = new Map<string, ClaudeMessageState>();
    const messageOrder: string[] = [];
    const seenToolUses = new Set<string>();
    const seenToolResults = new Set<string>();
    const toolUseNames = new Map<string, string>();
    const messageStepsCounted = new Set<string>();
    let anonymousIndex = 0;
    let isPendingCompaction = false;
    let activeLoopIndex: number | undefined;

    const closeActiveLoop = (at?: number) => {
        if (activeLoopIndex === undefined) return;
        const loop = analysis.loops.at(activeLoopIndex);
        if (!loop) return;
        if (at !== undefined && at > loop.endedAt) loop.endedAt = at;
        loop.durationMs = Math.max(0, loop.endedAt - loop.startedAt);
    };

    const touchActiveLoop = (at: number) => {
        if (activeLoopIndex === undefined) return;
        const loop = analysis.loops.at(activeLoopIndex);
        if (!loop) return;
        if (at > loop.endedAt) loop.endedAt = at;
        loop.durationMs = Math.max(0, loop.endedAt - loop.startedAt);
    };

    const scanToolsInBlocks = (
        blocks: readonly unknown[],
        isMain: boolean,
        loopIndex: number | undefined,
    ) => {
        for (const block of blocks) {
            if (!isRecord(block)) continue;
            if (block.type === 'tool_use') {
                const useId = typeof block.id === 'string' ? block.id : undefined;
                if (useId) {
                    if (seenToolUses.has(useId)) continue;
                    seenToolUses.add(useId);
                }
                const name = safeToolName(block.name);
                if (useId) toolUseNames.set(useId, name);
                recordToolCall(analysis, name);
                detectClaudeSkill(analysis, name, isRecord(block.input) ? block.input : undefined);
                if (isMain && loopIndex !== undefined) {
                    const loop = analysis.loops.at(loopIndex);
                    if (loop) loop.toolCalls += 1;
                }
                continue;
            }
            if (block.type === 'tool_result') {
                const useId = typeof block.tool_use_id === 'string' ? block.tool_use_id : undefined;
                if (useId) {
                    if (seenToolResults.has(useId)) continue;
                    seenToolResults.add(useId);
                }
                const name = (useId ? toolUseNames.get(useId) : undefined) ?? 'unknown';
                recordToolResult(analysis, name, {
                    failed: block.is_error === true,
                    outputBytes: toolOutputByteLength(block.content),
                });
            }
        }
    };

    await didStreamTranscriptLines(files.main, (line) => {
        scanner.scanLine(line, sink);
        const entry = parseJsonObject(line);
        if (!entry || entry.isSidechain === true) return;
        const at = parseTimestampMs(entry.timestamp);
        if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
            analysis.compactions += 1;
            isPendingCompaction = true;
            if (at !== undefined) touchActiveLoop(at);
            return;
        }
        const message = isRecord(entry.message) ? entry.message : undefined;
        const content = message?.content;
        if (entry.type === 'user') {
            if (isClaudePromptLine(entry)) {
                if (at !== undefined) {
                    closeActiveLoop();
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
                }
            } else if (at !== undefined) {
                touchActiveLoop(at);
            }
            if (Array.isArray(content)) scanToolsInBlocks(content, true, activeLoopIndex);
            return;
        }
        if (!message || entry.type !== 'assistant' || entry.isApiErrorMessage === true) return;
        const model = typeof message.model === 'string' ? message.model.trim() : '';
        if (!model || model === '<synthetic>') return;
        if (at !== undefined) touchActiveLoop(at);
        const usage = isRecord(message.usage) ? message.usage : undefined;
        if (usage && at !== undefined) {
            const cacheCreation = isRecord(usage.cache_creation) ? usage.cache_creation : undefined;
            const cacheWrite = nonNegativeNumber(usage.cache_creation_input_tokens);
            const cacheWrite1h = Math.min(
                cacheWrite,
                nonNegativeNumber(cacheCreation?.ephemeral_1h_input_tokens),
            );
            const input = nonNegativeNumber(usage.input_tokens);
            const cacheRead = nonNegativeNumber(usage.cache_read_input_tokens);
            const output = nonNegativeNumber(usage.output_tokens);
            const id =
                typeof message.id === 'string' && message.id
                    ? message.id
                    : `anon-${(anonymousIndex += 1)}`;
            const existing = messages.get(id);
            if (!existing) {
                const state: ClaudeMessageState = {
                    at,
                    model: model.slice(0, 200),
                    input,
                    cacheRead,
                    cacheWrite,
                    cacheWrite1h,
                    output,
                    afterCompaction: isPendingCompaction,
                    // Read-only hits carry no creation split, so leave TTL unset instead of clobbering an active 1h cache.
                    ...(cacheWrite1h > 0
                        ? { cacheTtlMinutes: 60 }
                        : cacheWrite > 0
                          ? { cacheTtlMinutes: 5 }
                          : {}),
                    ...(activeLoopIndex !== undefined && { loopLocalIndex: activeLoopIndex }),
                };
                isPendingCompaction = false;
                messages.set(id, state);
                messageOrder.push(id);
            } else {
                existing.input = Math.max(existing.input, input);
                existing.cacheRead = Math.max(existing.cacheRead, cacheRead);
                existing.cacheWrite = Math.max(existing.cacheWrite, cacheWrite);
                existing.cacheWrite1h = Math.max(existing.cacheWrite1h, cacheWrite1h);
                existing.output = Math.max(existing.output, output);
                if (cacheWrite1h > 0) existing.cacheTtlMinutes = 60;
                else if (cacheWrite > 0 && existing.cacheTtlMinutes === undefined)
                    existing.cacheTtlMinutes = 5;
            }
            if (activeLoopIndex !== undefined && !messageStepsCounted.has(id)) {
                messageStepsCounted.add(id);
                const loop = analysis.loops.at(activeLoopIndex);
                if (loop) {
                    loop.steps += 1;
                    loop.model = model.slice(0, 200);
                }
            }
        }
        if (Array.isArray(content)) scanToolsInBlocks(content, true, activeLoopIndex);
    });

    // Subagent side files contribute tools, skills, and output bytes without distorting main loops or cache timelines.
    const sideBlockLists = await Promise.all(
        files.side.map(async (side) => {
            const blocksList: unknown[][] = [];
            await didStreamTranscriptLines(side, (line) => {
                const entry = parseJsonObject(line);
                const message = entry && isRecord(entry.message) ? entry.message : undefined;
                if (message && Array.isArray(message.content)) blocksList.push(message.content);
            });
            return blocksList;
        }),
    );
    for (const blocksList of sideBlockLists) {
        for (const blocks of blocksList) scanToolsInBlocks(blocks, false, undefined);
    }

    let lastMeasuredTtlMinutes: number | undefined;
    for (const id of messageOrder) {
        const message = messages.get(id);
        if (!message) continue;
        if (message.cacheTtlMinutes !== undefined) lastMeasuredTtlMinutes = message.cacheTtlMinutes;
        const prompt = message.input + message.cacheRead + message.cacheWrite;
        analysis.peakContextTokens = Math.max(analysis.peakContextTokens, prompt);
        const floorK = contextFloorK(prompt);
        analysis.requests.push({
            at: message.at,
            model: message.model,
            input: message.input,
            cacheRead: message.cacheRead,
            cacheWrite: message.cacheWrite,
            cacheWrite1h: message.cacheWrite1h,
            output: message.output,
            afterCompaction: message.afterCompaction,
            ...(message.cacheTtlMinutes !== undefined && {
                cacheTtlMinutes: message.cacheTtlMinutes,
                cacheTtlSource: 'exact' as const,
            }),
            contextFloorK: floorK,
            ...(message.loopLocalIndex !== undefined && { loopLocalIndex: message.loopLocalIndex }),
        });
        if (message.loopLocalIndex !== undefined) {
            const loop = analysis.loops.at(message.loopLocalIndex);
            if (loop) {
                const total = prompt + message.output;
                loop.tokens += total;
                const price = priceOf(message.model.replace(/\[[^\]]*\]$/u, ''));
                if (price) {
                    loop.costUsd += costOf(
                        {
                            input: message.input,
                            output: message.output,
                            cacheRead: message.cacheRead,
                            cacheWrite: message.cacheWrite,
                            cacheWrite1h: message.cacheWrite1h,
                            reasoning: 0,
                        },
                        price,
                        { contextFloorK: floorK },
                    );
                }
            }
        }
    }

    if (lastMeasuredTtlMinutes !== undefined)
        analysis.defaultCacheTtl = { kind: 'exact', minutes: lastMeasuredTtlMinutes };
    analysis.timings.push(...timingsByKey.values());
    closeActiveLoop();
    return analysis;
}
