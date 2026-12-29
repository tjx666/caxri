import { Buffer } from 'node:buffer';
import { createInterface } from 'node:readline';

import type { AgentProvider, UsageCacheTtl } from '@caxri/protocol';

import type { AgentTranscriptLocation } from '../../agents';
import { openSafeAgentTranscript } from '../../agents';
import type { ServiceTier } from '../record';

/**
 * Outputs strictly larger than 16 KiB are counted as large tool outputs (diagnostic lead, not a token measurement).
 */
const LARGE_OUTPUT_BYTES = 16 * 1024;

/**
 * Maximum tool-output bytes counted per file read to keep malformed fixtures bounded.
 */
const MAX_LINE_SCAN_BYTES = 256 * 1024 * 1024;

/**
 * Tools that wait on an existing process or agent rather than starting new work. Reported neutrally as a count, never
 * labeled as waste.
 */
export const DIRECT_WAIT_TOOLS = new Set([
    'wait',
    'functions.wait',
    'write_stdin',
    'collaboration.wait_agent',
    'TaskOutput',
    'manage_task',
]);

export interface ConversationRequestSample {
    at: number;
    model: string;
    input: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite1h: number;
    output: number;
    afterCompaction: boolean;
    cacheTtlMinutes?: number;
    cacheTtlSource?: 'exact' | 'estimated';
    contextFloorK?: number;
    serviceTier?: ServiceTier;
    /**
     * 0-based index into this conversation's `loops` array when the request belongs to a loop.
     */
    loopLocalIndex?: number;
}

export interface ConversationModelTiming {
    model: string;
    outputTokens: number;
    durationMs: number;
}

interface ConversationLoopSample {
    startedAt: number;
    endedAt: number;
    durationMs: number;
    steps: number;
    toolCalls: number;
    tokens: number;
    costUsd: number;
    model?: string;
}

interface ToolAggregate {
    count: number;
    failedCount: number;
    outputBytes: number;
    largeOutputCount: number;
}

interface LargestToolOutputSample {
    tool: string;
    outputBytes: number;
}

export interface ConversationAnalysis {
    provider: AgentProvider;
    requests: ConversationRequestSample[];
    timings: ConversationModelTiming[];
    ttftByModel: Map<string, number[]>;
    loops: ConversationLoopSample[];
    tools: Map<string, ToolAggregate>;
    skills: Map<string, number>;
    largestOutput?: LargestToolOutputSample;
    compactions: number;
    /**
     * Peak prompt/context token count observed across per-request samples or provider snapshots (such as Grok
     * `_meta.totalTokens`).
     */
    peakContextTokens: number;
    isToolDataAvailable: boolean;
    isOutputBytesAvailable: boolean;
    isPerRequestCacheAvailable: boolean;
    isTpsAvailable: boolean;
    isTtftAvailable: boolean;
    /**
     * Conversation-level cache TTL when known or estimated independently of individual cache-write records.
     */
    defaultCacheTtl?: UsageCacheTtl;
}

export function createEmptyAnalysis(
    provider: AgentProvider,
    capabilities: Pick<
        ConversationAnalysis,
        | 'isToolDataAvailable'
        | 'isOutputBytesAvailable'
        | 'isPerRequestCacheAvailable'
        | 'isTpsAvailable'
        | 'isTtftAvailable'
    >,
): ConversationAnalysis {
    return {
        provider,
        requests: [],
        timings: [],
        ttftByModel: new Map(),
        loops: [],
        tools: new Map(),
        skills: new Map(),
        compactions: 0,
        peakContextTokens: 0,
        ...capabilities,
    };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function nonNegativeNumber(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function parseJsonObject(text: string): Record<string, unknown> | undefined {
    try {
        const parsed: unknown = JSON.parse(text);
        return isRecord(parsed) ? parsed : undefined;
    } catch {
        return undefined;
    }
}

export function parseTimestampMs(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0)
        return value < 100_000_000_000 ? Math.round(value * 1000) : Math.round(value);
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return undefined;
}

/**
 * Sanitizes a tool name to a bounded identifier with no arguments, paths, or secret values.
 */
export function safeToolName(raw: unknown): string {
    if (typeof raw !== 'string') return 'unknown';
    const trimmed = raw.trim();
    if (!trimmed) return 'unknown';
    if (/^[\w.:/-]{1,80}$/u.test(trimmed)) return trimmed;
    const prefix = /^([\w.:/-]+)/u.exec(trimmed)?.[1];
    return prefix ? prefix.slice(0, 80) : 'unknown';
}

export function recordToolCall(analysis: ConversationAnalysis, name: string): void {
    const safe = safeToolName(name);
    const existing = analysis.tools.get(safe) ?? {
        count: 0,
        failedCount: 0,
        outputBytes: 0,
        largeOutputCount: 0,
    };
    existing.count += 1;
    analysis.tools.set(safe, existing);
}

export function recordToolResult(
    analysis: ConversationAnalysis,
    name: string,
    options: { failed?: boolean; outputBytes?: number },
): void {
    const safe = safeToolName(name);
    const existing = analysis.tools.get(safe) ?? {
        count: 0,
        failedCount: 0,
        outputBytes: 0,
        largeOutputCount: 0,
    };
    if (options.failed) existing.failedCount += 1;
    const bytes = Math.max(0, Math.round(options.outputBytes ?? 0));
    if (bytes > 0) {
        existing.outputBytes += bytes;
        if (bytes > LARGE_OUTPUT_BYTES) existing.largeOutputCount += 1;
        if (!analysis.largestOutput || bytes > analysis.largestOutput.outputBytes)
            analysis.largestOutput = { tool: safe, outputBytes: bytes };
    }
    analysis.tools.set(safe, existing);
}

export function recordSkillUse(analysis: ConversationAnalysis, slug: string | undefined): void {
    if (!slug) return;
    analysis.skills.set(slug, (analysis.skills.get(slug) ?? 0) + 1);
}

export function recordTtftSample(
    analysis: ConversationAnalysis,
    model: string | undefined,
    ttftMs: number,
): void {
    // A 0ms TTFT comes from same-millisecond transcript timestamps rather than a real model wait.
    if (!Number.isFinite(ttftMs) || ttftMs <= 0) return;
    const trimmed = model?.trim();
    const key = trimmed && trimmed.length > 0 ? trimmed : 'unknown';
    const samples = analysis.ttftByModel.get(key) ?? [];
    samples.push(ttftMs);
    analysis.ttftByModel.set(key, samples);
}

/**
 * Counts UTF-8 byte length of a tool output payload without retaining any content text.
 */
export function toolOutputByteLength(value: unknown): number {
    let sum = 0;
    const stack: unknown[] = [value];
    while (stack.length > 0) {
        const current = stack.pop();
        if (typeof current === 'string') {
            sum += Buffer.byteLength(current, 'utf8');
        } else if (Array.isArray(current)) {
            for (const item of current) {
                if (isRecord(item)) stack.push(item.text ?? item.content);
                else if (typeof item === 'string') sum += Buffer.byteLength(item, 'utf8');
            }
        } else if (isRecord(current)) {
            stack.push(current.text ?? current.content);
        }
    }
    return sum;
}

/**
 * Streams a validated, non-symlinked transcript line by line without loading the whole file into memory. Returns false
 * when the file is missing or fails transcript security checks.
 */
export async function didStreamTranscriptLines(
    location: AgentTranscriptLocation,
    onLine: (line: string) => void,
): Promise<boolean> {
    const opened = await openSafeAgentTranscript(location);
    if (!opened) return false;
    const stream = opened.handle.createReadStream({ encoding: 'utf8' });
    const reader = createInterface({ input: stream, crlfDelay: Infinity });
    let bytesRead = 0;
    try {
        for await (const line of reader) {
            bytesRead += Buffer.byteLength(line, 'utf8') + 1;
            if (bytesRead > MAX_LINE_SCAN_BYTES) break;
            if (line.length > 0) onLine(line);
        }
        return true;
    } catch {
        return false;
    } finally {
        reader.close();
        stream.destroy();
    }
}
