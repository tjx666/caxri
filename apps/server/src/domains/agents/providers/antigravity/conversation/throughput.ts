import type { AgentThroughput } from '@caxri/protocol';
import { rememberBounded } from '@caxri/utils';

import type { AgentEnvironment } from '../../../contract';
import { isOpaqueAgentSessionId } from '../../../contract';
import { positiveTokens, ThroughputAccumulator } from '../../../throughput';
import type { AntigravityConversationStamp } from '../conversation-database';
import { antigravityConversationStamp, withAntigravityDatabase } from '../conversation-database';
import { antigravityConversationPath } from '../paths';
import {
    decodeWireFields,
    wireDurationMs,
    wireMessage,
    wireRepeatedVarint,
    wireString,
    wireTimestampMs,
    wireVarint,
} from '../protobuf-wire';

const MAX_CACHED_CONVERSATIONS = 32;
const MAX_STEPS = 50_000;
const MAX_GENERATIONS = 50_000;
const MAX_MODEL_NAME_CHARS = 200;

/**
 * Protobuf field numbers from `exa.cortex_pb.CortexStepMetadata`, `CortexStepGeneratorMetadata`, `ChatModelMetadata`,
 * and `exa.codeium_common_pb.ModelUsageStats` embedded in `agy`.
 */
const STEP_TYPE_USER_INPUT = 14;
const StepMetadata = { createdAt: 1, finishedGeneratingAt: 7, completedAt: 8 } as const;
const GeneratorMetadata = { chatModel: 1, stepIndices: 2 } as const;
const ChatModel = {
    usage: 4,
    timeToFirstToken: 11,
    streamingDuration: 12,
    responseModel: 19,
} as const;
const ModelUsage = { output: 3 } as const;

const STEP_META_FIELDS = new Set<number>([
    StepMetadata.createdAt,
    StepMetadata.finishedGeneratingAt,
    StepMetadata.completedAt,
]);
const GEN_META_FIELDS = new Set<number>([
    GeneratorMetadata.chatModel,
    GeneratorMetadata.stepIndices,
]);
const CHAT_MODEL_FIELDS = new Set<number>([
    ChatModel.usage,
    ChatModel.timeToFirstToken,
    ChatModel.streamingDuration,
    ChatModel.responseModel,
]);
const USAGE_FIELDS = new Set<number>([ModelUsage.output]);

/**
 * One model call's timing and output token count for throughput measurement. `durationMs` includes time to first token
 * and excludes tool execution, matching the Claude and Codex transcript contract.
 */
interface AntigravityThroughputGeneration {
    index: number;
    stepIndex?: number;
    completedAt?: number;
    durationMs?: number;
    timeToFirstTokenMs?: number;
    model?: string;
    outputTokens: number;
}

export interface AntigravityConversationThroughput {
    /**
     * `steps.idx` values of `STEP_TYPE_USER_INPUT` rows in step order, marking each turn boundary.
     */
    userStepIndices: number[];
    generations: AntigravityThroughputGeneration[];
}

interface StepTiming {
    createdAt?: number;
    finishedGeneratingAt?: number;
    completedAt?: number;
}

interface CachedThroughput {
    stamp: AntigravityConversationStamp;
    snapshot: AgentThroughput | null;
}

const cache = new Map<string, CachedThroughput>();

function blob(value: unknown): Uint8Array | undefined {
    return value instanceof Uint8Array ? value : undefined;
}

function isSameStamp(a: AntigravityConversationStamp, b: AntigravityConversationStamp): boolean {
    return a.inode === b.inode && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

function readStepTiming(metadataBlob: unknown): StepTiming {
    const metadata = decodeWireFields(blob(metadataBlob), STEP_META_FIELDS);
    const createdAt = wireTimestampMs(wireMessage(metadata, StepMetadata.createdAt));
    const finishedGeneratingAt = wireTimestampMs(
        wireMessage(metadata, StepMetadata.finishedGeneratingAt),
    );
    const completedAt = wireTimestampMs(wireMessage(metadata, StepMetadata.completedAt));
    return {
        ...(createdAt !== undefined && { createdAt }),
        ...(finishedGeneratingAt !== undefined && { finishedGeneratingAt }),
        ...(completedAt !== undefined && { completedAt }),
    };
}

function generationDurationMs(
    timeToFirstTokenMs: number | undefined,
    streamingDurationMs: number | undefined,
    stepTiming: StepTiming | undefined,
): number | undefined {
    if (timeToFirstTokenMs !== undefined || streamingDurationMs !== undefined) {
        const total = (timeToFirstTokenMs ?? 0) + (streamingDurationMs ?? 0);
        return total > 0 ? total : undefined;
    }
    if (
        stepTiming?.createdAt !== undefined &&
        stepTiming.finishedGeneratingAt !== undefined &&
        stepTiming.finishedGeneratingAt > stepTiming.createdAt
    )
        return stepTiming.finishedGeneratingAt - stepTiming.createdAt;
    return undefined;
}

function readAntigravityConversationThroughput(
    path: string,
): AntigravityConversationThroughput | undefined {
    return withAntigravityDatabase('throughput', path, (database) => {
        const steps = database
            .prepare(`SELECT idx, step_type, metadata FROM steps ORDER BY idx LIMIT ${MAX_STEPS}`)
            .all() as Array<{ idx: number; step_type: number; metadata: unknown }>;
        const userStepIndices: number[] = [];
        const stepTimings = new Map<number, StepTiming>();
        for (const step of steps) {
            if (step.step_type === STEP_TYPE_USER_INPUT) userStepIndices.push(step.idx);
            stepTimings.set(step.idx, readStepTiming(step.metadata));
        }
        const rows = database
            .prepare(`SELECT idx, data FROM gen_metadata ORDER BY idx LIMIT ${MAX_GENERATIONS}`)
            .all() as Array<{ idx: number; data: unknown }>;
        const generations: AntigravityThroughputGeneration[] = [];
        for (const row of rows) {
            const fields = decodeWireFields(blob(row.data), GEN_META_FIELDS);
            const chatModel = wireMessage(fields, GeneratorMetadata.chatModel, CHAT_MODEL_FIELDS);
            const usage = chatModel && wireMessage(chatModel, ChatModel.usage, USAGE_FIELDS);
            if (!usage) continue;
            const stepIndex = wireRepeatedVarint(fields, GeneratorMetadata.stepIndices).at(0);
            const stepTiming = stepIndex === undefined ? undefined : stepTimings.get(stepIndex);
            const timeToFirstTokenMs = wireDurationMs(
                wireMessage(chatModel, ChatModel.timeToFirstToken),
            );
            const streamingDurationMs = wireDurationMs(
                wireMessage(chatModel, ChatModel.streamingDuration),
            );
            const durationMs = generationDurationMs(
                timeToFirstTokenMs,
                streamingDurationMs,
                stepTiming,
            );
            const completedAt =
                stepTiming?.finishedGeneratingAt ??
                stepTiming?.completedAt ??
                (durationMs !== undefined && stepTiming?.createdAt !== undefined
                    ? stepTiming.createdAt + durationMs
                    : undefined);
            const model = wireString(chatModel, ChatModel.responseModel).slice(
                0,
                MAX_MODEL_NAME_CHARS,
            );
            generations.push({
                index: row.idx,
                ...(stepIndex !== undefined && { stepIndex }),
                ...(completedAt !== undefined && { completedAt }),
                ...(durationMs !== undefined && { durationMs }),
                ...(timeToFirstTokenMs !== undefined && { timeToFirstTokenMs }),
                ...(model && { model }),
                outputTokens: wireVarint(usage, ModelUsage.output),
            });
        }
        return { userStepIndices, generations };
    });
}

/**
 * Folds an Antigravity conversation's step turn boundaries and per-call generation timing into an `AgentThroughput`
 * snapshot. Each generation's `durationMs` includes time to first token and excludes tool execution, matching the
 * Claude and Codex transcript scanners. Only the first timed generation of a turn sets `turnTimeToFirstTokenMs` so
 * follow-up tool-result calls do not overwrite the prompt's first-token wait.
 */
export function buildAntigravityThroughput(
    record: AntigravityConversationThroughput,
): AgentThroughput | null {
    const accumulator = new ThroughputAccumulator();
    let userCursor = 0;
    let isTurnTtftRecorded = false;
    const advanceTurns = (upToStepIndex: number | undefined): void => {
        while (
            userCursor < record.userStepIndices.length &&
            (upToStepIndex === undefined || record.userStepIndices[userCursor] <= upToStepIndex)
        ) {
            accumulator.turnStarted();
            isTurnTtftRecorded = false;
            userCursor++;
        }
    };
    for (const generation of record.generations) {
        if (generation.stepIndex !== undefined) advanceTurns(generation.stepIndex);
        const outputTokens = positiveTokens(generation.outputTokens);
        if (
            outputTokens === undefined ||
            generation.durationMs === undefined ||
            generation.durationMs <= 0 ||
            generation.completedAt === undefined
        )
            continue;
        accumulator.response({
            completedAt: generation.completedAt,
            durationMs: generation.durationMs,
            key: String(generation.index),
            outputTokens,
            ...(generation.model !== undefined && { model: generation.model }),
        });
        if (!isTurnTtftRecorded && generation.timeToFirstTokenMs !== undefined) {
            accumulator.turnTimeToFirstToken(generation.timeToFirstTokenMs);
            isTurnTtftRecorded = true;
        }
    }
    advanceTurns(undefined);
    return accumulator.snapshot('antigravity');
}

/**
 * Reads throughput for one Antigravity conversation database, reusing the previous snapshot while the database and its
 * WAL stamp are unchanged.
 */
export async function readAntigravityThroughput(
    agentSessionId: string,
    environment: AgentEnvironment,
): Promise<AgentThroughput | null> {
    if (!isOpaqueAgentSessionId(agentSessionId)) return null;
    const path = antigravityConversationPath(environment, agentSessionId);
    const stamp = await antigravityConversationStamp(path);
    if (!stamp) {
        cache.delete(path);
        return null;
    }
    const cached = cache.get(path);
    if (cached && isSameStamp(cached.stamp, stamp)) {
        rememberBounded(cache, path, cached, MAX_CACHED_CONVERSATIONS);
        return cached.snapshot;
    }
    const record = readAntigravityConversationThroughput(path);
    const snapshot = record ? buildAntigravityThroughput(record) : null;
    rememberBounded(cache, path, { stamp, snapshot }, MAX_CACHED_CONVERSATIONS);
    return snapshot;
}
