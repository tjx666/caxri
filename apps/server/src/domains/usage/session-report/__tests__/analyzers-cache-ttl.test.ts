import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { writeAntigravityConversation } from '../../../agents/providers/antigravity/__tests__/fixtures/conversation-database';
import type { ModelPrice } from '../../pricing';
import { UsageTranscriptLocator } from '../../scanner';
import { analyzeAntigravityConversation } from '../antigravity-analyzer';
import { analyzeClaudeConversation } from '../claude-analyzer';
import { analyzeCodexConversation } from '../codex-analyzer';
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

describe('session-report analyzer cache TTLs', () => {
    it('leaves Claude TTL unset on read-only hits so an active 1h write stays 60m', async () => {
        const directory = await temporaryDirectory('caxri-ttl-claude-');
        const mainPath = join(directory, 'root', 'main.jsonl');
        const lines = [
            {
                type: 'assistant',
                timestamp: new Date(T0).toISOString(),
                message: {
                    id: 'msg-1h',
                    model: 'claude-opus-4-5',
                    usage: {
                        input_tokens: 100,
                        output_tokens: 20,
                        cache_creation_input_tokens: 10_000,
                        cache_creation: { ephemeral_1h_input_tokens: 10_000 },
                        cache_read_input_tokens: 0,
                    },
                    content: [],
                },
            },
            {
                type: 'assistant',
                timestamp: new Date(T0 + 60_000).toISOString(),
                message: {
                    id: 'msg-read',
                    model: 'claude-opus-4-5',
                    usage: {
                        input_tokens: 50,
                        output_tokens: 20,
                        cache_creation_input_tokens: 0,
                        cache_read_input_tokens: 10_000,
                    },
                    content: [],
                },
            },
        ];
        await writeFile(mainPath, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);

        const result = await analyzeClaudeConversation(
            {
                main: fileLocation(directory, mainPath),
                earlier: [],
                side: [],
                fingerprint: 'v1|test',
                bornAt: T0,
            },
            priceOf,
        );
        expect(result.requests[0]).toMatchObject({
            cacheTtlMinutes: 60,
            cacheTtlSource: 'exact',
        });
        expect(result.requests[1].cacheTtlMinutes).toBeUndefined();
        expect(result.defaultCacheTtl).toEqual({ kind: 'exact', minutes: 60 });
    });

    it('tags Antigravity requests and conversations with estimated 60m TTL', async () => {
        const home = await temporaryDirectory('caxri-ttl-agy-');
        const id = '7f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f8';
        await writeAntigravityConversation(home, {
            id,
            cwd: '/workspace/app',
            turns: [
                {
                    prompt: 'check',
                    reply: 'ok',
                    at: Math.floor(T0 / 1000),
                    model: 'gemini-pro-orchestrator',
                    usage: { input: 1_000, output: 200, cacheRead: 5_000, reasoning: 0 },
                },
            ],
        });
        const files = await new UsageTranscriptLocator({
            homeDirectory: home,
            variables: {},
        }).locate({ provider: 'antigravity', agentSessionId: id, cwd: '/workspace/app' });
        const result = await analyzeAntigravityConversation(files!, id, priceOf);

        expect(result.defaultCacheTtl).toEqual({ kind: 'estimated', minutes: 60 });
        expect(result.requests[0]).toMatchObject({
            cacheTtlMinutes: 60,
            cacheTtlSource: 'estimated',
        });
    });

    it('tags Codex as estimated 30m by default and unlimited under codexCacheForever', async () => {
        const directory = await temporaryDirectory('caxri-ttl-codex-');
        const mainPath = join(directory, 'root', 'rollout.jsonl');
        const lines = [
            {
                timestamp: new Date(T0).toISOString(),
                type: 'turn_context',
                payload: { model: 'gpt-5-codex' },
            },
            {
                timestamp: new Date(T0 + 1_000).toISOString(),
                type: 'event_msg',
                payload: {
                    type: 'token_count',
                    info: {
                        total_token_usage: {
                            input_tokens: 6_000,
                            cached_input_tokens: 2_000,
                            output_tokens: 200,
                        },
                        last_token_usage: {
                            input_tokens: 6_000,
                            cached_input_tokens: 2_000,
                            output_tokens: 200,
                        },
                    },
                },
            },
        ];
        await writeFile(mainPath, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
        const files = {
            main: fileLocation(directory, mainPath),
            earlier: [],
            side: [],
            fingerprint: 'v1|test',
            bornAt: T0,
        };

        const defaultResult = await analyzeCodexConversation(files, priceOf);
        expect(defaultResult.defaultCacheTtl).toEqual({ kind: 'estimated', minutes: 30 });
        expect(defaultResult.requests[0]).toMatchObject({
            cacheTtlMinutes: 30,
            cacheTtlSource: 'estimated',
        });

        const foreverResult = await analyzeCodexConversation(files, priceOf, {
            codexCacheForever: true,
        });
        expect(foreverResult.defaultCacheTtl).toEqual({ kind: 'unlimited' });
        expect(foreverResult.requests[0].cacheTtlMinutes).toBeUndefined();
    });

    it('tags Grok conversations with estimated 60m TTL', async () => {
        const directory = await temporaryDirectory('caxri-ttl-grok-');
        const mainPath = join(directory, 'root', 'updates.jsonl');
        await writeFile(
            mainPath,
            `${JSON.stringify({
                timestamp: new Date(T0).toISOString(),
                params: {
                    update: {
                        sessionUpdate: 'turn_completed',
                        prompt_id: 'p1',
                        usage: {
                            modelUsage: {
                                'grok-4': {
                                    inputTokens: 1_000,
                                    cachedReadTokens: 0,
                                    cacheCreationTokens: 0,
                                    outputTokens: 100,
                                    modelCalls: 1,
                                },
                            },
                        },
                    },
                },
            })}\n`,
        );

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
        expect(result.defaultCacheTtl).toEqual({ kind: 'estimated', minutes: 60 });
    });
});
