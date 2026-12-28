import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it, onTestFinished } from 'vitest';

import { writeAntigravityConversation } from '../../../agents/providers/antigravity/__tests__/fixtures/conversation-database';
import { encodeMessage } from '../../../agents/providers/antigravity/__tests__/fixtures/protobuf-encode';
import type { ModelPrice } from '../../pricing';
import { UsageTranscriptLocator } from '../../scanner';
import { analyzeAntigravityConversation } from '../antigravity-analyzer';
import { analyzeClaudeConversation } from '../claude-analyzer';
import { analyzeCodexConversation, normalizeCodexToolName } from '../codex-analyzer';
import { analyzeGrokConversation } from '../grok-analyzer';

const T0 = Date.parse('2026-12-20T10:00:00.000Z');
const PRICE: ModelPrice = [1e-6, 5e-6, 1e-7, 1.25e-6, 2e-6];
const priceOf = () => PRICE;

async function temporaryDirectory(prefix: string): Promise<string> {
    const rawDirectory = await mkdtemp(join(tmpdir(), prefix));
    const directory = await realpath(rawDirectory);
    await mkdir(join(directory, 'root'), { recursive: true });
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

function fileLocation(base: string, path: string) {
    return { baseRoot: base, root: join(base, 'root'), path };
}

describe('session-report provider analyzers', () => {
    it('analyzes Claude transcripts with message dedup, compact boundaries, side-file tools, and skills', async () => {
        const directory = await temporaryDirectory('caxri-sa-claude-');
        const mainPath = join(directory, 'root', 'main.jsonl');
        const sidePath = join(directory, 'root', 'side.jsonl');
        const lines = [
            {
                type: 'user',
                timestamp: new Date(T0).toISOString(),
                message: { role: 'user', content: 'Run tests' },
            },
            {
                type: 'assistant',
                timestamp: new Date(T0 + 2_000).toISOString(),
                requestId: 'req-1',
                message: {
                    id: 'msg-1',
                    model: 'claude-sonnet-4-5',
                    usage: {
                        input_tokens: 100,
                        output_tokens: 20,
                        cache_creation_input_tokens: 10_000,
                        cache_read_input_tokens: 0,
                    },
                    content: [
                        {
                            type: 'tool_use',
                            id: 'tu-1',
                            name: 'Read',
                            input: { file_path: '/repo/.agents/skills/unit-testing/SKILL.md' },
                        },
                    ],
                },
            },
            {
                type: 'assistant',
                timestamp: new Date(T0 + 3_000).toISOString(),
                requestId: 'req-1',
                message: {
                    id: 'msg-1',
                    model: 'claude-sonnet-4-5',
                    usage: {
                        input_tokens: 100,
                        output_tokens: 60,
                        cache_creation_input_tokens: 10_000,
                        cache_read_input_tokens: 0,
                    },
                    content: [],
                },
            },
            {
                type: 'user',
                timestamp: new Date(T0 + 4_000).toISOString(),
                message: {
                    role: 'user',
                    content: [
                        {
                            type: 'tool_result',
                            tool_use_id: 'tu-1',
                            content: 'a'.repeat(18_000),
                            is_error: false,
                        },
                    ],
                },
            },
            {
                type: 'system',
                subtype: 'compact_boundary',
                timestamp: new Date(T0 + 5_000).toISOString(),
            },
            {
                type: 'assistant',
                timestamp: new Date(T0 + 6_000).toISOString(),
                requestId: 'req-2',
                message: {
                    id: 'msg-2',
                    model: 'claude-sonnet-4-5',
                    usage: {
                        input_tokens: 50,
                        output_tokens: 30,
                        cache_creation_input_tokens: 4_000,
                        cache_read_input_tokens: 2_000,
                    },
                    content: [],
                },
            },
        ];
        await writeFile(mainPath, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
        await writeFile(
            sidePath,
            `${JSON.stringify({
                type: 'assistant',
                message: {
                    content: [
                        {
                            type: 'tool_use',
                            id: 'tu-side',
                            name: 'Bash',
                            input: { command: 'caxri skills get debug' },
                        },
                    ],
                },
            })}\n`,
        );

        const result = await analyzeClaudeConversation(
            {
                main: fileLocation(directory, mainPath),
                earlier: [],
                side: [fileLocation(directory, sidePath)],
                fingerprint: 'v1|test',
                bornAt: T0,
            },
            priceOf,
        );

        expect(result.isTtftAvailable).toBe(false);
        expect(result.requests).toHaveLength(2);
        expect(result.requests[0].output).toBe(60);
        expect(result.requests[1].afterCompaction).toBe(true);
        expect(result.compactions).toBe(1);
        expect(result.loops).toHaveLength(1);
        expect(result.loops[0].steps).toBe(2);
        expect(result.loops[0].toolCalls).toBe(1);
        expect(result.tools.get('Read')).toMatchObject({
            count: 1,
            failedCount: 0,
            outputBytes: 18_000,
            largeOutputCount: 1,
        });
        expect(result.tools.get('Bash')?.count).toBe(1);
        expect(
            result.skills
                .keys()
                .toArray()
                .toSorted((left, right) => left.localeCompare(right)),
        ).toEqual(['debug', 'unit-testing']);
    });

    it('normalizes Codex split namespace+name tools and skips forked replay bursts', async () => {
        expect(normalizeCodexToolName({ namespace: 'functions', name: 'exec' })).toBe(
            'functions.exec',
        );
        expect(normalizeCodexToolName({ namespace: 'functions', name: 'functions.wait' })).toBe(
            'functions.wait',
        );

        const directory = await temporaryDirectory('caxri-sa-codex-');
        const mainPath = join(directory, 'root', 'rollout.jsonl');
        const lines = [
            {
                timestamp: new Date(T0).toISOString(),
                type: 'session_meta',
                payload: { forked_from_id: 'parent-1' },
            },
            {
                timestamp: new Date(T0 + 100).toISOString(),
                type: 'event_msg',
                payload: {
                    type: 'token_count',
                    info: {
                        total_token_usage: {
                            input_tokens: 99_000,
                            cached_input_tokens: 90_000,
                            output_tokens: 1_000,
                        },
                        last_token_usage: {
                            input_tokens: 99_000,
                            cached_input_tokens: 90_000,
                            output_tokens: 1_000,
                        },
                    },
                },
            },
            {
                timestamp: new Date(T0 + 5_000).toISOString(),
                type: 'turn_context',
                payload: { model: 'gpt-5-codex' },
            },
            {
                timestamp: new Date(T0 + 5_000).toISOString(),
                type: 'event_msg',
                payload: { type: 'task_started' },
            },
            {
                timestamp: new Date(T0 + 6_000).toISOString(),
                type: 'response_item',
                payload: {
                    type: 'function_call',
                    call_id: 'c1',
                    namespace: 'collaboration',
                    name: 'wait_agent',
                    arguments: JSON.stringify({ path: '/repo/.agents/skills/commit/SKILL.md' }),
                },
            },
            {
                timestamp: new Date(T0 + 7_000).toISOString(),
                type: 'response_item',
                payload: {
                    type: 'function_call_output',
                    call_id: 'c1',
                    output: 'Process exited with code 2\nfailed',
                },
            },
            {
                timestamp: new Date(T0 + 8_000).toISOString(),
                type: 'event_msg',
                payload: {
                    type: 'token_count',
                    info: {
                        total_token_usage: {
                            input_tokens: 105_000,
                            cached_input_tokens: 92_000,
                            output_tokens: 1_200,
                        },
                        last_token_usage: {
                            input_tokens: 6_000,
                            cached_input_tokens: 2_000,
                            output_tokens: 200,
                        },
                    },
                },
            },
            {
                timestamp: new Date(T0 + 9_000).toISOString(),
                type: 'event_msg',
                payload: { type: 'task_complete' },
            },
        ];
        await writeFile(mainPath, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);

        const result = await analyzeCodexConversation(
            {
                main: fileLocation(directory, mainPath),
                earlier: [],
                side: [],
                fingerprint: 'v1|test',
                bornAt: T0,
            },
            priceOf,
        );

        expect(result.requests).toHaveLength(1);
        expect(result.requests[0]).toMatchObject({
            model: 'gpt-5-codex',
            input: 4_000,
            cacheRead: 2_000,
            output: 200,
        });
        expect(result.tools.get('collaboration.wait_agent')).toMatchObject({
            count: 1,
            failedCount: 1,
        });
        expect(result.skills.get('commit')).toBe(1);
        expect(result.loops).toHaveLength(1);
        expect(result.loops[0].durationMs).toBe(4_000);
    });

    it('prefers Antigravity transcript_full.jsonl for untruncated bytes and pairs GENERIC results FIFO', async () => {
        const home = await temporaryDirectory('caxri-sa-agy-');
        const id = '6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f8';
        const atSec = Math.floor(T0 / 1000);
        await writeAntigravityConversation(home, {
            id,
            cwd: '/workspace/app',
            turns: [
                {
                    prompt: 'check',
                    reply: 'ok',
                    at: atSec,
                    model: 'gemini-3-flash',
                    usage: { input: 1_000, output: 200, cacheRead: 5_000, reasoning: 0 },
                },
            ],
        });
        const logsDirectory = join(
            home,
            '.gemini/antigravity-cli/brain',
            id,
            '.system_generated/logs',
        );
        await mkdir(logsDirectory, { recursive: true });
        const planner = JSON.stringify({
            type: 'PLANNER_RESPONSE',
            step_index: 1,
            tool_calls: [
                {
                    name: 'read_file',
                    args: { Path: JSON.stringify('/repo/.agents/skills/debug/SKILL.md') },
                },
            ],
        });
        const genericFull = JSON.stringify({
            type: 'GENERIC',
            status: 'ERROR',
            exit_code: 1,
            content: 'z'.repeat(19_000),
        });
        const genericCompact = JSON.stringify({
            type: 'GENERIC',
            status: 'DONE',
            content: 'short',
        });
        await writeFile(
            join(logsDirectory, 'transcript_full.jsonl'),
            `${planner}\n${genericFull}\n`,
        );
        await writeFile(join(logsDirectory, 'transcript.jsonl'), `${planner}\n${genericCompact}\n`);

        const files = await new UsageTranscriptLocator({
            homeDirectory: home,
            variables: {},
        }).locate({ provider: 'antigravity', agentSessionId: id, cwd: '/workspace/app' });
        const result = await analyzeAntigravityConversation(files!, id, priceOf);

        expect(result.isToolDataAvailable).toBe(true);
        expect(result.isOutputBytesAvailable).toBe(true);
        expect(result.tools.get('read_file')).toMatchObject({
            count: 1,
            failedCount: 1,
            outputBytes: 19_000,
            largeOutputCount: 1,
        });
        expect(result.skills.get('debug')).toBe(1);
    });

    it('does not consume future Antigravity checkpoints for a generation lacking stepIndex', async () => {
        const home = await temporaryDirectory('caxri-sa-agy-cp-');
        const id = '6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f9';
        const atSec = Math.floor(T0 / 1000);
        await writeAntigravityConversation(home, {
            id,
            cwd: '/workspace/app',
            turns: [
                {
                    prompt: 'first',
                    reply: 'one',
                    at: atSec,
                    model: 'gemini-3-flash',
                    usage: { input: 100, output: 50, cacheRead: 10_000, reasoning: 0 },
                },
                {
                    prompt: 'second',
                    reply: 'two',
                    at: atSec + 10,
                    model: 'gemini-3-flash',
                    usage: { input: 100, output: 50, cacheRead: 10_000, reasoning: 0 },
                },
            ],
        });
        const files = await new UsageTranscriptLocator({
            homeDirectory: home,
            variables: {},
        }).locate({ provider: 'antigravity', agentSessionId: id, cwd: '/workspace/app' });
        const database = new Database(files!.main.path);
        try {
            const meta = encodeMessage([[1, [[1, atSec + 5]]]]);
            database
                .prepare(
                    'INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)',
                )
                .run(
                    10,
                    23,
                    3,
                    meta,
                    encodeMessage([
                        [1, 23],
                        [5, meta],
                    ]),
                );
            // Replace gen_metadata idx 0 with a record omitting field 2 (stepIndices).
            const noStepIndexGen = encodeMessage([
                [
                    1,
                    [
                        [
                            4,
                            [
                                [1, 1318],
                                [2, 100],
                                [3, 50],
                                [5, 10_000],
                                [9, 0],
                            ],
                        ],
                        [19, 'gemini-3-flash'],
                    ],
                ],
            ]);
            database
                .prepare('UPDATE gen_metadata SET data = ?, size = ? WHERE idx = 0')
                .run(noStepIndexGen, noStepIndexGen.length);
        } finally {
            database.close();
        }
        const result = await analyzeAntigravityConversation(files!, id, priceOf);
        expect(result.compactions).toBe(1);
        expect(result.requests.every((request) => !request.afterCompaction)).toBe(true);
    });

    it('analyzes Grok updates with peak context, compaction, delta bytes, and honest unavailable flags', async () => {
        const directory = await temporaryDirectory('caxri-sa-grok-');
        const mainPath = join(directory, 'root', 'updates.jsonl');
        const lines = [
            {
                timestamp: new Date(T0).toISOString(),
                params: {
                    update: { sessionUpdate: 'user_message_chunk', _meta: { totalTokens: 48_000 } },
                },
            },
            {
                timestamp: new Date(T0 + 1_000).toISOString(),
                params: {
                    update: { sessionUpdate: 'auto_compact_completed' },
                },
            },
            {
                timestamp: new Date(T0 + 2_000).toISOString(),
                params: {
                    update: {
                        sessionUpdate: 'tool_call',
                        toolCallId: 'tc-1',
                        name: 'read_file',
                        rawInput: { path: '/repo/.agents/skills/react/SKILL.md' },
                    },
                },
            },
            {
                timestamp: new Date(T0 + 3_000).toISOString(),
                params: {
                    update: {
                        sessionUpdate: 'tool_call_update',
                        toolCallId: 'tc-1',
                        status: 'in_progress',
                        rawOutput: 'x'.repeat(1_000),
                    },
                },
            },
            {
                timestamp: new Date(T0 + 4_000).toISOString(),
                params: {
                    update: {
                        sessionUpdate: 'tool_call_update',
                        toolCallId: 'tc-1',
                        status: 'failed',
                        rawOutput: 'x'.repeat(1_500),
                    },
                },
            },
            {
                timestamp: new Date(T0 + 5_000).toISOString(),
                params: {
                    update: {
                        sessionUpdate: 'turn_completed',
                        prompt_id: 'p1',
                        usage: {
                            modelUsage: {
                                'grok-4': {
                                    inputTokens: 10_000,
                                    cachedReadTokens: 4_000,
                                    cacheCreationTokens: 0,
                                    outputTokens: 300,
                                    modelCalls: 2,
                                },
                            },
                        },
                    },
                },
            },
        ];
        await writeFile(mainPath, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);

        const result = await analyzeGrokConversation(
            {
                main: fileLocation(directory, mainPath),
                earlier: [],
                side: [],
                fingerprint: 'v1|test',
                bornAt: T0,
            },
            priceOf,
        );

        expect(result.isPerRequestCacheAvailable).toBe(false);
        expect(result.isTpsAvailable).toBe(false);
        expect(result.isTtftAvailable).toBe(false);
        expect(result.peakContextTokens).toBe(48_000);
        expect(result.compactions).toBe(1);
        expect(result.tools.get('read_file')).toMatchObject({
            count: 1,
            failedCount: 1,
            outputBytes: 1_500,
        });
        expect(result.skills.get('react')).toBe(1);
        expect(result.loops).toHaveLength(1);
        expect(result.loops[0].durationMs).toBe(5_000);
    });
});
