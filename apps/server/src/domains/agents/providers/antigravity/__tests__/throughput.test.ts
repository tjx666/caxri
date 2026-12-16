import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildAntigravityThroughput, readAntigravityThroughput } from '../conversation/throughput';
import { antigravityConversationPath } from '../paths';
import { wireDurationMs } from '../protobuf-wire';
import { writeAntigravityConversation } from './fixtures/conversation-database';

const CONVERSATION_ID = '11111111-2222-3333-4444-555555555555';
const BASE_SECONDS = Math.floor(Date.parse('2026-10-10T08:00:00.000Z') / 1_000);

describe('wireDurationMs', () => {
    it('decodes seconds and nanoseconds into milliseconds', () => {
        expect(
            wireDurationMs([
                { number: 1, varint: 3 },
                { number: 2, varint: 724_500_000 },
            ]),
        ).toBe(3_725);
        expect(wireDurationMs([{ number: 2, varint: 450_000_000 }])).toBe(450);
        expect(wireDurationMs([])).toBe(0);
    });

    it('rejects missing or out-of-range durations', () => {
        expect(wireDurationMs(undefined)).toBeUndefined();
        expect(wireDurationMs([{ number: 1, varint: Number.MAX_SAFE_INTEGER }])).toBeUndefined();
        expect(wireDurationMs([{ number: 2, varint: 1_000_000_000 }])).toBeUndefined();
    });
});

describe('buildAntigravityThroughput', () => {
    it('returns null when no generation has both output tokens and positive duration', () => {
        expect(
            buildAntigravityThroughput({
                userStepIndices: [0],
                generations: [
                    {
                        index: 0,
                        stepIndex: 1,
                        completedAt: 10_000,
                        outputTokens: 0,
                        durationMs: 500,
                    },
                    { index: 1, stepIndex: 2, completedAt: 20_000, outputTokens: 100 },
                ],
            }),
        ).toBeNull();
    });

    it('tracks turn totals, per-model aggregates, and only the first TTFT of each turn', () => {
        const snapshot = buildAntigravityThroughput({
            userStepIndices: [0, 3],
            generations: [
                {
                    index: 0,
                    stepIndex: 1,
                    completedAt: 10_000,
                    durationMs: 4_000,
                    timeToFirstTokenMs: 1_200,
                    model: 'gemini-4-neon',
                    outputTokens: 400,
                },
                {
                    index: 1,
                    stepIndex: 2,
                    completedAt: 16_000,
                    durationMs: 2_000,
                    timeToFirstTokenMs: 800,
                    model: 'gemini-4-neon',
                    outputTokens: 200,
                },
                {
                    index: 2,
                    stepIndex: 4,
                    completedAt: 30_000,
                    durationMs: 5_000,
                    timeToFirstTokenMs: 1_500,
                    model: 'claude-sonnet-4-6',
                    outputTokens: 500,
                },
            ],
        });
        expect(snapshot).toMatchObject({
            provider: 'antigravity',
            turnTimeToFirstTokenMs: 1_500,
            turn: { outputTokens: 500, durationMs: 5_000, responseCount: 1 },
            session: { outputTokens: 1_100, durationMs: 11_000, responseCount: 3 },
            recent: { outputTokens: 1_100, durationMs: 11_000, responseCount: 3 },
        });
        expect(snapshot?.byModel).toEqual([
            { model: 'gemini-4-neon', outputTokens: 600, durationMs: 6_000, responseCount: 2 },
            { model: 'claude-sonnet-4-6', outputTokens: 500, durationMs: 5_000, responseCount: 1 },
        ]);
    });

    it('clears turn totals when a new prompt has not yet produced a response while keeping the previous TTFT', () => {
        const snapshot = buildAntigravityThroughput({
            userStepIndices: [0, 2],
            generations: [
                {
                    index: 0,
                    stepIndex: 1,
                    completedAt: 10_000,
                    durationMs: 2_000,
                    timeToFirstTokenMs: 900,
                    model: 'gemini-4-neon',
                    outputTokens: 300,
                },
            ],
        });
        expect(snapshot).toMatchObject({
            turnTimeToFirstTokenMs: 900,
            turn: { outputTokens: 0, durationMs: 0, responseCount: 0 },
            session: { outputTokens: 300, durationMs: 2_000, responseCount: 1 },
        });
    });
});

describe('readAntigravityThroughput', () => {
    let home: string;

    beforeEach(async () => {
        home = await mkdtemp(join(tmpdir(), 'caxri-agy-throughput-'));
    });

    afterEach(async () => {
        await rm(home, { force: true, recursive: true });
    });

    const environment = () => ({ homeDirectory: home, variables: {} });

    it('reads TTFT plus streaming duration from gen_metadata and refreshes when the database changes', async () => {
        await writeAntigravityConversation(home, {
            id: CONVERSATION_ID,
            turns: [
                {
                    prompt: 'First prompt',
                    at: BASE_SECONDS,
                    responses: [
                        {
                            reply: 'Tool call plan',
                            at: BASE_SECONDS + 1,
                            finishedGeneratingAt: BASE_SECONDS + 5,
                            model: 'gemini-4-neon',
                            timeToFirstTokenMs: 1_500,
                            streamingDurationMs: 2_500,
                            usage: { input: 1_000, output: 400 },
                        },
                        {
                            reply: 'Final answer',
                            at: BASE_SECONDS + 6,
                            finishedGeneratingAt: BASE_SECONDS + 9,
                            model: 'gemini-4-neon',
                            timeToFirstTokenMs: 600,
                            streamingDurationMs: 1_400,
                            usage: { input: 1_200, output: 200 },
                        },
                    ],
                },
            ],
        });

        const first = await readAntigravityThroughput(CONVERSATION_ID, environment());
        expect(first).toMatchObject({
            provider: 'antigravity',
            turnTimeToFirstTokenMs: 1_500,
            turn: { outputTokens: 600, durationMs: 6_000, responseCount: 2 },
            session: { outputTokens: 600, durationMs: 6_000, responseCount: 2 },
            samples: [
                {
                    outputTokens: 400,
                    durationMs: 4_000,
                    completedAt: (BASE_SECONDS + 5) * 1_000,
                    model: 'gemini-4-neon',
                },
                {
                    outputTokens: 200,
                    durationMs: 2_000,
                    completedAt: (BASE_SECONDS + 9) * 1_000,
                    model: 'gemini-4-neon',
                },
            ],
        });

        const databasePath = antigravityConversationPath(environment(), CONVERSATION_ID);
        await rm(databasePath, { force: true });
        await rm(`${databasePath}-wal`, { force: true });
        await rm(`${databasePath}-shm`, { force: true });
        await writeAntigravityConversation(home, {
            id: CONVERSATION_ID,
            turns: [
                {
                    prompt: 'First prompt',
                    at: BASE_SECONDS,
                    reply: 'First answer',
                    finishedGeneratingAt: BASE_SECONDS + 5,
                    model: 'gemini-4-neon',
                    timeToFirstTokenMs: 1_500,
                    streamingDurationMs: 2_500,
                    usage: { input: 1_000, output: 400 },
                },
                {
                    prompt: 'Second prompt',
                    at: BASE_SECONDS + 10,
                    reply: 'Second answer',
                    finishedGeneratingAt: BASE_SECONDS + 14,
                    model: 'gemini-4-neon',
                    timeToFirstTokenMs: 1_000,
                    streamingDurationMs: 2_000,
                    usage: { input: 1_400, output: 300 },
                },
            ],
        });

        const second = await readAntigravityThroughput(CONVERSATION_ID, environment());
        expect(second).toMatchObject({
            turnTimeToFirstTokenMs: 1_000,
            turn: { outputTokens: 300, durationMs: 3_000, responseCount: 1 },
            session: { outputTokens: 700, durationMs: 7_000, responseCount: 2 },
        });
    });

    it('falls back to step finished_generating_at minus created_at when ChatModel durations are absent', async () => {
        await writeAntigravityConversation(home, {
            id: CONVERSATION_ID,
            turns: [
                {
                    prompt: 'Fallback timing',
                    at: BASE_SECONDS,
                    reply: 'Done',
                    finishedGeneratingAt: BASE_SECONDS + 6,
                    model: 'gemini-4-neon',
                    usage: { input: 500, output: 250 },
                },
            ],
        });

        const result = await readAntigravityThroughput(CONVERSATION_ID, environment());
        expect(result).toMatchObject({
            provider: 'antigravity',
            session: { outputTokens: 250, durationMs: 5_000, responseCount: 1 },
        });
        expect(result?.turnTimeToFirstTokenMs).toBeUndefined();
    });

    it('returns null for missing, invalid-id, or corrupt databases', async () => {
        expect(await readAntigravityThroughput('../escape', environment())).toBeNull();
        expect(await readAntigravityThroughput(CONVERSATION_ID, environment())).toBeNull();

        await writeAntigravityConversation(home, {
            id: CONVERSATION_ID,
            turns: [{ prompt: 'hello', at: BASE_SECONDS }],
        });
        const databasePath = antigravityConversationPath(environment(), CONVERSATION_ID);
        await writeFile(databasePath, 'not-a-sqlite-database');
        expect(await readAntigravityThroughput(CONVERSATION_ID, environment())).toBeNull();
    });
});
