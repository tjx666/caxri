import type Database from 'better-sqlite3';

import {
    decodeWireFields,
    wireMessage,
    wireRepeatedVarint,
    wireString,
    wireTimestampMs,
    wireVarint,
} from '../protobuf-wire';

const MAX_GENERATIONS = 50_000;
const MAX_MODEL_NAME_CHARS = 200;

const StepMetadata = { createdAt: 1 } as const;
const GeneratorMetadata = { chatModel: 1, stepIndices: 2 } as const;
const ChatModel = { usage: 4, responseModel: 19, modelDisplayName: 21 } as const;
const ModelUsage = {
    input: 2,
    output: 3,
    cacheWrite: 4,
    cacheRead: 5,
    thinkingOutput: 9,
} as const;

const STEP_META_FIELDS = new Set<number>([StepMetadata.createdAt]);
const GEN_META_FIELDS = new Set<number>([
    GeneratorMetadata.chatModel,
    GeneratorMetadata.stepIndices,
]);
const CHAT_MODEL_FIELDS = new Set<number>([
    ChatModel.usage,
    ChatModel.responseModel,
    ChatModel.modelDisplayName,
]);
const LATEST_GENERATIONS_LIMIT = 8;
const USAGE_FIELDS = new Set<number>([
    ModelUsage.input,
    ModelUsage.output,
    ModelUsage.cacheWrite,
    ModelUsage.cacheRead,
    ModelUsage.thinkingOutput,
]);
const LATEST_GEN_META_FIELDS = new Set<number>([GeneratorMetadata.chatModel]);
const LATEST_CHAT_MODEL_FIELDS = new Set<number>([ChatModel.usage]);
const LATEST_USAGE_FIELDS = new Set<number>([
    ModelUsage.input,
    ModelUsage.output,
    ModelUsage.cacheWrite,
    ModelUsage.cacheRead,
]);

/**
 * Per-call token counts from one `gen_metadata` row without timing or model metadata.
 */
export interface AntigravityGenerationUsage {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
}

/**
 * One model call's billed tokens. `input` excludes cache reads, which Antigravity reports separately; `output` already
 * includes `reasoning` (`thinking_output_tokens`).
 */
export interface AntigravityGeneration {
    index: number;
    at?: number;
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    reasoning: number;
}

export interface StepTimes {
    activity: number[];
    byIndex: Map<number, number>;
}

function blob(value: unknown): Uint8Array | undefined {
    return value instanceof Uint8Array ? value : undefined;
}

/**
 * Normalizes `ChatModelMetadata.model_display_name` (for example `"Gemini Neon (High)"`, `"Claude Opus 5.5 (High)"`, or
 * `"Orchestrator (Neon)"`) to a slug used only when `response_model` (field 19) is absent.
 */
export function normalizeModelDisplayName(raw: string): string {
    const trimmed = raw.trim();
    const orchestratorMatch = /^orchestrator\s*\(([^()]+)\)$/iu.exec(trimmed);
    if (orchestratorMatch) {
        const variant = orchestratorMatch[1]
            .trim()
            .toLowerCase()
            .replaceAll(/[^a-z0-9]+/gu, '-')
            .replaceAll(/^-+|-+$/gu, '');
        if (!variant || variant === 'carbon') return 'gemini-pro-orchestrator';
        return `gemini-pro-orchestrator-${variant}`;
    }
    const withoutLevel = trimmed
        .replace(/\s*\([^()]*\)\s*$/u, '')
        .trim()
        .toLowerCase();
    if (!withoutLevel) return '';
    return withoutLevel.replaceAll(/[^a-z0-9]+/gu, '-').replaceAll(/^-+|-+$/gu, '');
}

/**
 * Records a step's creation timestamp from its `metadata` protobuf blob, skipping unread fields.
 */
export function readStepTime(times: StepTimes, index: number, metadataBlob: unknown): void {
    const metadata = decodeWireFields(blob(metadataBlob), STEP_META_FIELDS);
    const at = wireTimestampMs(wireMessage(metadata, StepMetadata.createdAt));
    if (at === undefined) return;
    times.activity.push(at);
    times.byIndex.set(index, at);
}

/**
 * Decodes billed model generations from `gen_metadata`, skipping unread fields and falling back to normalized
 * `model_display_name` when `response_model` is empty.
 */
export function readGenerations(
    database: Database.Database,
    times: StepTimes,
): AntigravityGeneration[] {
    const rows = database
        .prepare(`SELECT idx, data FROM gen_metadata ORDER BY idx LIMIT ${MAX_GENERATIONS}`)
        .all() as Array<{ idx: number; data: unknown }>;
    const generations: AntigravityGeneration[] = [];
    for (const row of rows) {
        const fields = decodeWireFields(blob(row.data), GEN_META_FIELDS);
        const chatModel = wireMessage(fields, GeneratorMetadata.chatModel, CHAT_MODEL_FIELDS);
        const usage = chatModel && wireMessage(chatModel, ChatModel.usage, USAGE_FIELDS);
        if (!usage) continue;
        const stepIndex = wireRepeatedVarint(fields, GeneratorMetadata.stepIndices).at(0);
        const at = stepIndex === undefined ? undefined : times.byIndex.get(stepIndex);
        const model =
            wireString(chatModel, ChatModel.responseModel).trim() ||
            normalizeModelDisplayName(wireString(chatModel, ChatModel.modelDisplayName));
        generations.push({
            index: row.idx,
            ...(at !== undefined && { at }),
            model: model.slice(0, MAX_MODEL_NAME_CHARS) || 'unknown',
            input: wireVarint(usage, ModelUsage.input),
            output: wireVarint(usage, ModelUsage.output),
            cacheRead: wireVarint(usage, ModelUsage.cacheRead),
            cacheWrite: wireVarint(usage, ModelUsage.cacheWrite),
            reasoning: wireVarint(usage, ModelUsage.thinkingOutput),
        });
    }
    return generations;
}

/**
 * Reads the newest non-zero `gen_metadata` token counts without touching `steps` or unread protobuf fields.
 */
export function readLatestGenerationUsage(
    database: Database.Database,
): AntigravityGenerationUsage | undefined {
    const rows = database
        .prepare(
            `SELECT data FROM gen_metadata ORDER BY idx DESC LIMIT ${LATEST_GENERATIONS_LIMIT}`,
        )
        .all() as Array<{ data: unknown }>;
    for (const row of rows) {
        const fields = decodeWireFields(blob(row.data), LATEST_GEN_META_FIELDS);
        const chatModel = wireMessage(
            fields,
            GeneratorMetadata.chatModel,
            LATEST_CHAT_MODEL_FIELDS,
        );
        const usage = chatModel && wireMessage(chatModel, ChatModel.usage, LATEST_USAGE_FIELDS);
        if (!usage) continue;
        const input = wireVarint(usage, ModelUsage.input);
        const output = wireVarint(usage, ModelUsage.output);
        const cacheRead = wireVarint(usage, ModelUsage.cacheRead);
        const cacheWrite = wireVarint(usage, ModelUsage.cacheWrite);
        if (input + output + cacheRead + cacheWrite > 0) {
            return { input, output, cacheRead, cacheWrite };
        }
    }
    return undefined;
}
