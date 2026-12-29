import { dirname, join } from 'node:path';

import {
    ANTIGRAVITY_STEP_STATUS_DONE,
    ANTIGRAVITY_STEP_TYPE_CHECKPOINT,
    ANTIGRAVITY_STEP_TYPE_USER_INPUT,
    readAntigravityConversationAnalysisData,
    stripAntigravityGenericHeader,
    unquoteAntigravityTranscriptArgument,
} from '../../agents';
import { costOf } from '../pricing';
import { contextFloorK } from '../record';
import type { UsageTranscriptFiles } from '../scanner';
import type { ModelPriceLookup } from '../summary';
import { skillSlugFromFilePath, skillSlugsFromCommand } from './skill-detector';
import type { ConversationAnalysis } from './types';
import {
    createEmptyAnalysis,
    didStreamTranscriptLines,
    isRecord,
    parseJsonObject,
    recordSkillUse,
    recordToolCall,
    recordToolResult,
    recordTtftSample,
    safeToolName,
    toolOutputByteLength,
} from './types';

/**
 * Empirical retention window for Antigravity implicit prompt caches (observed high hit rates up to ~60m, dropping
 * sharply past 70m). Kept local to `usage` to avoid importing `agent-chat`.
 */
const ANTIGRAVITY_CACHE_TTL_MINUTES = 60;

function antigravityLogRoots(databasePath: string, conversationId: string) {
    const stateDirectory = dirname(dirname(databasePath));
    const brainRoot = join(stateDirectory, 'brain');
    const systemRoot = join(brainRoot, conversationId, '.system_generated');
    const logsRoot = join(systemRoot, 'logs');
    return { brainRoot, systemRoot, logsRoot };
}

function detectAntigravitySkill(
    analysis: ConversationAnalysis,
    name: string,
    rawArguments: Record<string, unknown> | undefined,
): void {
    if (!rawArguments) return;
    if (name === 'read_file' || name === 'view_file') {
        const pathValue = rawArguments.Path ?? rawArguments.AbsolutePath ?? rawArguments.path;
        recordSkillUse(
            analysis,
            skillSlugFromFilePath(unquoteAntigravityTranscriptArgument(pathValue)),
        );
        return;
    }
    if (name === 'run_command') {
        const commandValue = rawArguments.CommandLine ?? rawArguments.command;
        const slugs = skillSlugsFromCommand(unquoteAntigravityTranscriptArgument(commandValue));
        for (const slug of slugs) recordSkillUse(analysis, slug);
    }
}

/**
 * Analyzes an Antigravity conversation from its SQLite database (loops, checkpoints, per-call tokens, TPS, and TTFT)
 * plus its brain JSONL transcript when present (preferring `transcript_full.jsonl` for untruncated tool output byte
 * counts, falling back to `transcript.jsonl`).
 */
export async function analyzeAntigravityConversation(
    files: UsageTranscriptFiles,
    conversationId: string,
    priceOf: ModelPriceLookup,
): Promise<ConversationAnalysis> {
    const analysis = createEmptyAnalysis('antigravity', {
        isToolDataAvailable: false,
        isOutputBytesAvailable: false,
        isPerRequestCacheAvailable: true,
        isTpsAvailable: true,
        isTtftAvailable: true,
    });
    analysis.defaultCacheTtl = { kind: 'estimated', minutes: ANTIGRAVITY_CACHE_TTL_MINUTES };
    const data = readAntigravityConversationAnalysisData(files.main.path);
    const stepLoopIndex = new Map<number, number>();
    const checkpointStepIndices: number[] = [];
    let lastKnownAt: number | undefined;

    const steps = data?.steps ?? [];
    for (const step of steps) {
        const at = step.completedAt ?? step.finishedGeneratingAt ?? step.createdAt;
        if (at !== undefined) lastKnownAt = at;
        if (
            step.stepType === ANTIGRAVITY_STEP_TYPE_CHECKPOINT &&
            step.status === ANTIGRAVITY_STEP_STATUS_DONE
        ) {
            analysis.compactions += 1;
            checkpointStepIndices.push(step.idx);
        }
        if (step.stepType === ANTIGRAVITY_STEP_TYPE_USER_INPUT) {
            const startedAt = step.createdAt ?? at ?? lastKnownAt ?? 0;
            analysis.loops.push({
                startedAt,
                endedAt: at ?? startedAt,
                durationMs: Math.max(0, (at ?? startedAt) - startedAt),
                steps: 0,
                toolCalls: 0,
                tokens: 0,
                costUsd: 0,
            });
            stepLoopIndex.set(step.idx, analysis.loops.length - 1);
            continue;
        }
        const activeIndex = analysis.loops.length - 1;
        if (activeIndex >= 0) {
            const loop = analysis.loops[activeIndex];
            loop.steps += 1;
            if (at !== undefined && at > loop.endedAt) loop.endedAt = at;
            loop.durationMs = Math.max(0, loop.endedAt - loop.startedAt);
            stepLoopIndex.set(step.idx, activeIndex);
        }
    }

    const ttftRecordedForLoop = new Set<number>();
    let checkpointCursor = 0;
    let isPendingCompaction = false;
    const generations = data?.generations ?? [];
    for (const generation of generations) {
        while (
            generation.stepIndex !== undefined &&
            checkpointCursor < checkpointStepIndices.length &&
            checkpointStepIndices[checkpointCursor] <= generation.stepIndex
        ) {
            isPendingCompaction = true;
            checkpointCursor += 1;
        }
        const at = generation.at ?? generation.completedAt ?? lastKnownAt;
        const loopLocalIndex =
            generation.stepIndex === undefined
                ? undefined
                : stepLoopIndex.get(generation.stepIndex);
        const prompt = generation.input + generation.cacheRead + generation.cacheWrite;
        analysis.peakContextTokens = Math.max(analysis.peakContextTokens, prompt);
        const floorK = contextFloorK(prompt);
        if (at !== undefined) {
            analysis.requests.push({
                at,
                model: generation.model,
                input: generation.input,
                cacheRead: generation.cacheRead,
                cacheWrite: generation.cacheWrite,
                cacheWrite1h: 0,
                output: generation.output,
                afterCompaction: isPendingCompaction,
                cacheTtlMinutes: ANTIGRAVITY_CACHE_TTL_MINUTES,
                cacheTtlSource: 'estimated',
                contextFloorK: floorK,
                ...(loopLocalIndex !== undefined && { loopLocalIndex }),
            });
            isPendingCompaction = false;
        }
        if (
            generation.output > 0 &&
            generation.durationMs !== undefined &&
            generation.durationMs > 0
        )
            analysis.timings.push({
                model: generation.model,
                outputTokens: generation.output,
                durationMs: generation.durationMs,
            });
        const ttftKey = loopLocalIndex ?? -(generation.index + 1);
        if (!ttftRecordedForLoop.has(ttftKey) && generation.timeToFirstTokenMs !== undefined) {
            ttftRecordedForLoop.add(ttftKey);
            recordTtftSample(analysis, generation.model, generation.timeToFirstTokenMs);
        }
        if (loopLocalIndex !== undefined) {
            const loop = analysis.loops.at(loopLocalIndex);
            if (loop) {
                loop.tokens += prompt + generation.output;
                loop.model = generation.model;
                const price = priceOf(generation.model);
                if (price) {
                    loop.costUsd += costOf(
                        {
                            input: generation.input,
                            output: generation.output,
                            cacheRead: generation.cacheRead,
                            cacheWrite: generation.cacheWrite,
                            cacheWrite1h: 0,
                            reasoning: generation.reasoning,
                        },
                        price,
                        { contextFloorK: floorK },
                    );
                }
            }
        }
    }

    const { brainRoot, systemRoot, logsRoot } = antigravityLogRoots(
        files.main.path,
        conversationId,
    );
    const pendingToolQueue: string[] = [];
    const scanLine = (line: string) => {
        const entry = parseJsonObject(line);
        if (!entry) return;
        if (entry.type === 'USER_INPUT') {
            pendingToolQueue.length = 0;
            return;
        }
        if (entry.type === 'PLANNER_RESPONSE' && Array.isArray(entry.tool_calls)) {
            const stepIndex = typeof entry.step_index === 'number' ? entry.step_index : undefined;
            const loopIndex = stepIndex === undefined ? undefined : stepLoopIndex.get(stepIndex);
            for (const call of entry.tool_calls) {
                if (!isRecord(call)) continue;
                const name = safeToolName(call.name);
                recordToolCall(analysis, name);
                pendingToolQueue.push(name);
                detectAntigravitySkill(analysis, name, isRecord(call.args) ? call.args : undefined);
                if (loopIndex !== undefined) {
                    const loop = analysis.loops.at(loopIndex);
                    if (loop) loop.toolCalls += 1;
                }
            }
            return;
        }
        if (entry.type === 'GENERIC') {
            const name = pendingToolQueue.shift() ?? 'unknown';
            const rawContent = typeof entry.content === 'string' ? entry.content : '';
            const body = stripAntigravityGenericHeader(rawContent);
            const hasNonZeroExit = typeof entry.exit_code === 'number' && entry.exit_code !== 0;
            const isError = entry.status === 'ERROR' || hasNonZeroExit || entry.error !== undefined;
            recordToolResult(analysis, name, {
                failed: isError,
                outputBytes: toolOutputByteLength(body),
            });
        }
    };

    const fullLocation = {
        anchorRoot: brainRoot,
        baseRoot: systemRoot,
        root: logsRoot,
        path: join(logsRoot, 'transcript_full.jsonl'),
    };
    const compactLocation = {
        anchorRoot: brainRoot,
        baseRoot: systemRoot,
        root: logsRoot,
        path: join(logsRoot, 'transcript.jsonl'),
    };
    const hasLog =
        (await didStreamTranscriptLines(fullLocation, scanLine)) ||
        (await didStreamTranscriptLines(compactLocation, scanLine));
    if (hasLog) {
        analysis.isToolDataAvailable = true;
        analysis.isOutputBytesAvailable = true;
    }
    return analysis;
}
