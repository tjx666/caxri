import { withAntigravityDatabase } from '../conversation-database';
import {
    decodeWireFields,
    wireDurationMs,
    wireMessage,
    wireRepeatedVarint,
    wireString,
    wireTimestampMs,
    wireVarint,
} from '../protobuf-wire';
import { normalizeModelDisplayName } from './generations';

const MAX_STEPS = 50_000;
const MAX_GENERATIONS = 50_000;
const MAX_MODEL_NAME_CHARS = 200;

/**
 * `CortexStepType` and `CortexStepStatus` constants shared with `conversation-database.ts` and `throughput.ts`.
 */
export const ANTIGRAVITY_STEP_TYPE_USER_INPUT = 14;
export const ANTIGRAVITY_STEP_TYPE_CHECKPOINT = 23;
export const ANTIGRAVITY_STEP_STATUS_DONE = 3;

const StepMetadata = { createdAt: 1, finishedGeneratingAt: 7, completedAt: 8 } as const;
const GeneratorMetadata = { chatModel: 1, stepIndices: 2 } as const;
const ChatModel = {
    usage: 4,
    timeToFirstToken: 11,
    streamingDuration: 12,
    responseModel: 19,
    modelDisplayName: 21,
} as const;
const ModelUsage = {
    input: 2,
    output: 3,
    cacheWrite: 4,
    cacheRead: 5,
    thinkingOutput: 9,
} as const;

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
    ChatModel.modelDisplayName,
]);
const USAGE_FIELDS = new Set<number>([
    ModelUsage.input,
    ModelUsage.output,
    ModelUsage.cacheWrite,
    ModelUsage.cacheRead,
    ModelUsage.thinkingOutput,
]);

export interface AntigravityAnalysisStep {
    idx: number;
    stepType: number;
    status: number;
    createdAt?: number;
    finishedGeneratingAt?: number;
    completedAt?: number;
}

export interface AntigravityAnalysisGeneration {
    index: number;
    stepIndex?: number;
    at?: number;
    completedAt?: number;
    durationMs?: number;
    timeToFirstTokenMs?: number;
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    reasoning: number;
}

export interface AntigravityConversationAnalysisData {
    steps: AntigravityAnalysisStep[];
    generations: AntigravityAnalysisGeneration[];
}

function blob(value: unknown): Uint8Array | undefined {
    return value instanceof Uint8Array ? value : undefined;
}

function generationDurationMs(
    timeToFirstTokenMs: number | undefined,
    streamingDurationMs: number | undefined,
    step: AntigravityAnalysisStep | undefined,
): number | undefined {
    if (timeToFirstTokenMs !== undefined || streamingDurationMs !== undefined) {
        const total = (timeToFirstTokenMs ?? 0) + (streamingDurationMs ?? 0);
        return total > 0 ? total : undefined;
    }
    if (
        step?.createdAt !== undefined &&
        step.finishedGeneratingAt !== undefined &&
        step.finishedGeneratingAt > step.createdAt
    )
        return step.finishedGeneratingAt - step.createdAt;
    return undefined;
}

/**
 * Reads content-free step metadata and generation usage/timing from an Antigravity conversation database for the
 * single-Session Usage analysis page, keeping protobuf field ownership inside the `agents` domain.
 */
export function readAntigravityConversationAnalysisData(
    path: string,
): AntigravityConversationAnalysisData | undefined {
    return withAntigravityDatabase('usage', path, (database) => {
        const rows = database
            .prepare(
                `SELECT idx, step_type, status, metadata FROM steps ORDER BY idx LIMIT ${MAX_STEPS}`,
            )
            .all() as Array<{
            idx: number;
            step_type: number;
            status: number;
            metadata: unknown;
        }>;
        const steps: AntigravityAnalysisStep[] = [];
        const byIndex = new Map<number, AntigravityAnalysisStep>();
        for (const row of rows) {
            const metadata = decodeWireFields(blob(row.metadata), STEP_META_FIELDS);
            const createdAt = wireTimestampMs(wireMessage(metadata, StepMetadata.createdAt));
            const finishedGeneratingAt = wireTimestampMs(
                wireMessage(metadata, StepMetadata.finishedGeneratingAt),
            );
            const completedAt = wireTimestampMs(wireMessage(metadata, StepMetadata.completedAt));
            const step: AntigravityAnalysisStep = {
                idx: row.idx,
                stepType: row.step_type,
                status: row.status,
                ...(createdAt !== undefined && { createdAt }),
                ...(finishedGeneratingAt !== undefined && { finishedGeneratingAt }),
                ...(completedAt !== undefined && { completedAt }),
            };
            steps.push(step);
            byIndex.set(step.idx, step);
        }

        const genRows = database
            .prepare(`SELECT idx, data FROM gen_metadata ORDER BY idx LIMIT ${MAX_GENERATIONS}`)
            .all() as Array<{ idx: number; data: unknown }>;
        const generations: AntigravityAnalysisGeneration[] = [];
        for (const row of genRows) {
            const fields = decodeWireFields(blob(row.data), GEN_META_FIELDS);
            const chatModel = wireMessage(fields, GeneratorMetadata.chatModel, CHAT_MODEL_FIELDS);
            const usage = chatModel && wireMessage(chatModel, ChatModel.usage, USAGE_FIELDS);
            if (!usage) continue;
            const stepIndex = wireRepeatedVarint(fields, GeneratorMetadata.stepIndices).at(0);
            const step = stepIndex === undefined ? undefined : byIndex.get(stepIndex);
            const timeToFirstTokenMs = wireDurationMs(
                wireMessage(chatModel, ChatModel.timeToFirstToken),
            );
            const streamingDurationMs = wireDurationMs(
                wireMessage(chatModel, ChatModel.streamingDuration),
            );
            const durationMs = generationDurationMs(timeToFirstTokenMs, streamingDurationMs, step);
            const completedAt =
                step?.finishedGeneratingAt ??
                step?.completedAt ??
                (durationMs !== undefined && step?.createdAt !== undefined
                    ? step.createdAt + durationMs
                    : undefined);
            const model =
                wireString(chatModel, ChatModel.responseModel).trim() ||
                normalizeModelDisplayName(wireString(chatModel, ChatModel.modelDisplayName));
            generations.push({
                index: row.idx,
                ...(stepIndex !== undefined && { stepIndex }),
                ...(step?.createdAt !== undefined && { at: step.createdAt }),
                ...(completedAt !== undefined && { completedAt }),
                ...(durationMs !== undefined && { durationMs }),
                ...(timeToFirstTokenMs !== undefined && { timeToFirstTokenMs }),
                model: model.slice(0, MAX_MODEL_NAME_CHARS) || 'unknown',
                input: wireVarint(usage, ModelUsage.input),
                output: wireVarint(usage, ModelUsage.output),
                cacheRead: wireVarint(usage, ModelUsage.cacheRead),
                cacheWrite: wireVarint(usage, ModelUsage.cacheWrite),
                reasoning: wireVarint(usage, ModelUsage.thinkingOutput),
            });
        }

        return { steps, generations };
    });
}
