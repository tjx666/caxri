import { Buffer } from 'node:buffer';
import type { FileHandle } from 'node:fs/promises';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { readBoundedRegularFileText } from '@caxri/system';

import { isRecord, stringField } from '../../../chat-items';

/**
 * Bounded readers for Antigravity's on-disk subagent and swarm metadata under
 * `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/`.
 *
 * Every read is fail-open (missing, oversized, or malformed files return empty/undefined rather than throwing) so a
 * future `agy` layout change degrades cleanly without disturbing the parent Chat.
 */

const AGY_DEFAULT_APP_DATA_DIRECTORY = 'antigravity-cli';
const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/u;
const TASK_KEY_PATTERN = /^task-\d{1,12}$/u;
const MAX_SUBAGENT_META_BYTES = 16 * 1024;
const MAX_SWARM_MEMBERS_BYTES = 256 * 1024;
const MAX_TAIL_BYTES_PER_TICK = 2 * 1024 * 1024;
const MAX_TAIL_REMAINDER_BYTES = 2 * 1024 * 1024;
const MAX_HISTORY_BYTES = 2 * 1024 * 1024;
const MAX_TASK_LOG_HISTORY_BYTES = 64 * 1024;
const SWARM_IDLE_WAKE_MODES = new Set(['mentions', 'anything', 'all', 'any']);

export interface FileStatStamp {
    mtimeMs: number;
    size: number;
}

export interface FileTail {
    offset: number;
    mtimeMs: number;
    size: number;
    remainder: Buffer;
}

export type FileTailStatus = 'ok' | 'missing' | 'unchanged' | 'error';

export interface SubagentMetadata {
    id: string;
    role?: string;
    typeName?: string;
    state?: string;
    killed: boolean;
    stat: FileStatStamp;
}

export interface SwarmMember {
    id: string;
    name: string;
    model?: string;
    state: 'running' | 'idle' | 'stopped';
}

export function isSafeAntigravityConversationId(id: string): boolean {
    return CONVERSATION_ID_PATTERN.test(id);
}

export function isSafeAntigravityTaskKey(key: string): boolean {
    return TASK_KEY_PATTERN.test(key);
}

function readGoFlag(arguments_: readonly string[], names: readonly string[]): string | undefined {
    for (let index = 0; index < arguments_.length; index += 1) {
        const argument = arguments_[index];
        if (!argument) continue;
        for (const name of names) {
            if (argument === name) {
                const next = arguments_.at(index + 1);
                if (next !== undefined && !next.startsWith('-')) return next;
            } else if (argument.startsWith(`${name}=`)) {
                return argument.slice(name.length + 1);
            }
        }
    }
    return undefined;
}

/**
 * Resolves the `brain/` directory that an `agy acp` process writes its `.system_generated/` records into.
 */
export function resolveAntigravityBrainDirectory({
    args,
    environment,
    homeDirectory,
}: {
    args: readonly string[];
    environment: NodeJS.ProcessEnv;
    homeDirectory?: string;
}): string {
    const fallbackHome = homeDirectory ?? environment.HOME ?? environment.USERPROFILE ?? homedir();
    const geminiDirectory =
        readGoFlag(args, ['--gemini-dir', '--gemini_dir', '-gemini-dir', '-gemini_dir']) ??
        environment.GEMINI_HOME ??
        join(fallbackHome, '.gemini');
    const appDataDirectory =
        readGoFlag(args, ['--app-data-dir', '--app_data_dir', '-app-data-dir', '-app_data_dir']) ??
        AGY_DEFAULT_APP_DATA_DIRECTORY;
    return isAbsolute(appDataDirectory)
        ? join(appDataDirectory, 'brain')
        : join(geminiDirectory, appDataDirectory, 'brain');
}

export function antigravityTranscriptPath(brainDirectory: string, conversationId: string): string {
    return join(brainDirectory, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
}

export function antigravityTaskLogPath(
    brainDirectory: string,
    conversationId: string,
    taskKey: string,
): string {
    return join(brainDirectory, conversationId, '.system_generated', 'tasks', `${taskKey}.log`);
}

function antigravitySubagentsDirectoryPath(brainDirectory: string, rootSessionId: string): string {
    return join(brainDirectory, rootSessionId, '.system_generated', 'subagents');
}

function antigravitySubagentMetadataPath(
    brainDirectory: string,
    rootSessionId: string,
    childSessionId: string,
): string {
    return join(
        antigravitySubagentsDirectoryPath(brainDirectory, rootSessionId),
        `${childSessionId}.json`,
    );
}

export function antigravitySwarmMembersPath(brainDirectory: string, rootSessionId: string): string {
    return join(brainDirectory, rootSessionId, '.system_generated', 'swarm', 'members.json');
}

export function emptyFileTail(): FileTail {
    return { offset: 0, mtimeMs: 0, size: 0, remainder: Buffer.alloc(0) };
}

function isMissingError(error: unknown): boolean {
    return (
        typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
    );
}

async function readFileSlice(
    filePath: string,
    startOffset: number,
    length: number,
): Promise<{ buffer: Buffer; status: 'ok' } | { status: 'missing' | 'error' }> {
    let handle: FileHandle;
    try {
        handle = await open(filePath, 'r');
    } catch (error) {
        return { status: isMissingError(error) ? 'missing' : 'error' };
    }
    try {
        const buffer = Buffer.allocUnsafe(length);
        const { bytesRead } = await handle.read(buffer, 0, length, startOffset);
        return {
            buffer: bytesRead === length ? buffer : buffer.subarray(0, bytesRead),
            status: 'ok',
        };
    } catch {
        return { status: 'error' };
    } finally {
        await handle.close();
    }
}

async function safeStat(
    filePath: string,
): Promise<'missing' | 'error' | { info: FileStatStamp; isFile: boolean }> {
    try {
        const info = await stat(filePath);
        return { info: { mtimeMs: info.mtimeMs, size: info.size }, isFile: info.isFile() };
    } catch (error) {
        return isMissingError(error) ? 'missing' : 'error';
    }
}

/**
 * Seeds a tail cursor at the current end of `filePath` so existing history is not re-processed as live directives.
 */
export async function seedFileTailAtEnd(filePath: string, tail: FileTail): Promise<void> {
    const result = await safeStat(filePath);
    if (typeof result === 'string' || !result.isFile) return;
    tail.offset = result.info.size;
    tail.mtimeMs = result.info.mtimeMs;
    tail.size = result.info.size;
    tail.remainder = Buffer.alloc(0);
}

/**
 * Incrementally reads newly appended JSONL lines from `filePath`, advancing `tail` in place with strict byte bounds.
 */
export async function readAppendedLines(
    filePath: string,
    tail: FileTail,
): Promise<{ lines: string[]; status: FileTailStatus }> {
    const st = await safeStat(filePath);
    if (st === 'missing') return { lines: [], status: 'missing' };
    if (st === 'error') return { lines: [], status: 'error' };
    if (!st.isFile) return { lines: [], status: 'missing' };

    if (st.info.size < tail.offset) {
        tail.offset = 0;
        tail.remainder = Buffer.alloc(0);
    }
    if (st.info.size === tail.offset && st.info.mtimeMs === tail.mtimeMs) {
        return { lines: [], status: 'unchanged' };
    }

    tail.mtimeMs = st.info.mtimeMs;
    tail.size = st.info.size;
    const remainingBytes = st.info.size - tail.offset;
    if (remainingBytes <= 0) return { lines: [], status: 'unchanged' };

    const bytesToRead = Math.min(remainingBytes, MAX_TAIL_BYTES_PER_TICK);
    const slice = await readFileSlice(filePath, tail.offset, bytesToRead);
    if (slice.status !== 'ok') return { lines: [], status: slice.status };
    if (slice.buffer.length === 0) return { lines: [], status: 'unchanged' };

    tail.offset += slice.buffer.length;
    const combined =
        tail.remainder.length > 0 ? Buffer.concat([tail.remainder, slice.buffer]) : slice.buffer;
    const lines: string[] = [];
    let start = 0;
    for (let index = 0; index < combined.length; index += 1) {
        if (combined[index] !== 0x0a) {
            continue;
        }

        const line = combined.subarray(start, index).toString('utf8').trim();
        if (line.length > 0) lines.push(line);
        start = index + 1;
    }
    const trailing = combined.subarray(start);
    tail.remainder =
        trailing.length > MAX_TAIL_REMAINDER_BYTES ? Buffer.alloc(0) : Buffer.from(trailing);
    return { lines, status: 'ok' };
}

/**
 * Finds the byte boundary before any incomplete trailing UTF-8 multibyte sequence so chunked binary slices never decode
 * into replacement characters across read ticks.
 */
function completeUtf8Length(buffer: Buffer): number {
    const length = buffer.length;
    if (length === 0) return 0;
    const last = buffer[length - 1];
    if (last < 0x80) return length;
    let index = length - 1;
    let continuations = 0;
    while (index > 0 && continuations < 3 && (buffer[index] & 0xc0) === 0x80) {
        index -= 1;
        continuations += 1;
    }
    const lead = buffer[index];
    let expected: number;
    if ((lead & 0xe0) === 0xc0) expected = 2;
    else if ((lead & 0xf0) === 0xe0) expected = 3;
    else if ((lead & 0xf8) === 0xf0) expected = 4;
    else return length;
    return length - index < expected ? index : length;
}

/**
 * Incrementally reads newly appended raw UTF-8 text from a background task log file, advancing `tail` in place with
 * strict byte bounds. Sets `reset: true` when the file shrank and reading restarted from byte 0.
 */
export async function readAppendedText(
    filePath: string,
    tail: FileTail,
): Promise<{ delta: string; status: FileTailStatus; reset: boolean }> {
    const st = await safeStat(filePath);
    if (st === 'missing') return { delta: '', status: 'missing', reset: false };
    if (st === 'error') return { delta: '', status: 'error', reset: false };
    if (!st.isFile) return { delta: '', status: 'missing', reset: false };

    let isReset = false;
    if (st.info.size < tail.offset) {
        tail.offset = 0;
        tail.remainder = Buffer.alloc(0);
        isReset = true;
    }
    if (st.info.size === tail.offset && st.info.mtimeMs === tail.mtimeMs) {
        return { delta: '', status: 'unchanged', reset: false };
    }

    tail.mtimeMs = st.info.mtimeMs;
    tail.size = st.info.size;
    const remainingBytes = st.info.size - tail.offset;
    if (remainingBytes <= 0) return { delta: '', status: 'unchanged', reset: false };

    const bytesToRead = Math.min(remainingBytes, MAX_TAIL_BYTES_PER_TICK);
    const slice = await readFileSlice(filePath, tail.offset, bytesToRead);
    if (slice.status !== 'ok') return { delta: '', status: slice.status, reset: false };
    if (slice.buffer.length === 0) return { delta: '', status: 'unchanged', reset: false };

    tail.offset += slice.buffer.length;
    const combined =
        tail.remainder.length > 0 ? Buffer.concat([tail.remainder, slice.buffer]) : slice.buffer;
    const completeLength = completeUtf8Length(combined);
    const delta = combined.subarray(0, completeLength).toString('utf8');
    tail.remainder =
        completeLength < combined.length
            ? Buffer.from(combined.subarray(completeLength))
            : Buffer.alloc(0);
    return { delta, status: 'ok', reset: isReset };
}

/**
 * Reads the bounded UTF-8 tail of a background task log file for on-demand history reconstruction.
 */
export async function readTaskLogHistory(
    filePath: string,
): Promise<{ output: string; truncated: boolean } | undefined> {
    const st = await safeStat(filePath);
    if (typeof st === 'string' || !st.isFile) return undefined;
    const isTruncated = st.info.size > MAX_TASK_LOG_HISTORY_BYTES;
    const startOffset = isTruncated ? st.info.size - MAX_TASK_LOG_HISTORY_BYTES : 0;
    const length = st.info.size - startOffset;
    if (length === 0) return { output: '', truncated: false };

    const slice = await readFileSlice(filePath, startOffset, length);
    if (slice.status !== 'ok') return undefined;
    let buffer = slice.buffer;
    if (isTruncated) {
        // Drop any leading UTF-8 continuation bytes left by slicing mid-character.
        let offset = 0;
        while (offset < buffer.length && (buffer[offset] & 0xc0) === 0x80) offset += 1;
        buffer = buffer.subarray(offset);
    }
    return { output: buffer.toString('utf8'), truncated: isTruncated };
}

/**
 * Reads the bounded tail of a child transcript file from disk for on-demand history reconstruction.
 */
export async function readTranscriptHistoryLines(
    filePath: string,
): Promise<{ lines: string[]; truncated: boolean } | undefined> {
    const st = await safeStat(filePath);
    if (typeof st === 'string' || !st.isFile) return undefined;
    const isTruncated = st.info.size > MAX_HISTORY_BYTES;
    const startOffset = isTruncated ? st.info.size - MAX_HISTORY_BYTES : 0;
    const length = st.info.size - startOffset;
    if (length === 0) return { lines: [], truncated: false };

    const slice = await readFileSlice(filePath, startOffset, length);
    if (slice.status !== 'ok') return undefined;
    let text = slice.buffer.toString('utf8');
    if (isTruncated) {
        const newline = text.indexOf('\n');
        text = newline === -1 ? '' : text.slice(newline + 1);
    }
    const lines = text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    return { lines, truncated: isTruncated };
}

/**
 * Reads `.system_generated/subagents/<childId>.json` when it changed since `previousStat`.
 */
export async function readAntigravitySubagentMetadata(
    brainDirectory: string,
    rootSessionId: string,
    childSessionId: string,
    previousStat?: FileStatStamp,
): Promise<SubagentMetadata | 'unchanged' | undefined> {
    if (
        !isSafeAntigravityConversationId(rootSessionId) ||
        !isSafeAntigravityConversationId(childSessionId)
    )
        return undefined;
    const metaPath = antigravitySubagentMetadataPath(brainDirectory, rootSessionId, childSessionId);
    const st = await safeStat(metaPath);
    if (typeof st === 'string' || !st.isFile || st.info.size > MAX_SUBAGENT_META_BYTES)
        return undefined;
    if (
        previousStat &&
        previousStat.mtimeMs === st.info.mtimeMs &&
        previousStat.size === st.info.size
    )
        return 'unchanged';

    let text: string;
    try {
        text = await readBoundedRegularFileText(metaPath, MAX_SUBAGENT_META_BYTES);
    } catch {
        return undefined;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return undefined;
    }
    if (!isRecord(parsed)) return undefined;
    const descriptor = isRecord(parsed.subagentDescriptor) ? parsed.subagentDescriptor : undefined;
    const role = descriptor ? stringField(descriptor.role) : undefined;
    const typeName = descriptor ? stringField(descriptor.typeName) : undefined;
    const state = stringField(parsed.state);
    const isKilled = state?.trim().toUpperCase() === 'SUBAGENT_STATE_KILLED';
    return {
        id: childSessionId,
        ...(role && { role }),
        ...(typeName && { typeName }),
        ...(state && { state }),
        killed: isKilled,
        stat: st.info,
    };
}

/**
 * Lists child conversation ids currently present under `.system_generated/subagents/`.
 */
export async function listAntigravitySubagentIds(
    brainDirectory: string,
    rootSessionId: string,
    maxCount = 64,
): Promise<string[]> {
    if (!isSafeAntigravityConversationId(rootSessionId)) return [];
    let entries: string[];
    try {
        entries = await readdir(antigravitySubagentsDirectoryPath(brainDirectory, rootSessionId));
    } catch {
        return [];
    }
    const ids: string[] = [];
    for (const name of entries) {
        if (ids.length >= maxCount) break;
        if (!name.endsWith('.json')) continue;
        const id = name.slice(0, -5);
        if (id !== rootSessionId && isSafeAntigravityConversationId(id)) ids.push(id);
    }
    return ids;
}

/**
 * Reads `.system_generated/swarm/members.json` when it changed since `previousStat`.
 */
export async function readAntigravitySwarmMembers(
    membersPath: string,
    previousStat?: FileStatStamp,
): Promise<'unchanged' | { stat: FileStatStamp; members: SwarmMember[] } | undefined> {
    const st = await safeStat(membersPath);
    if (typeof st === 'string' || !st.isFile || st.info.size > MAX_SWARM_MEMBERS_BYTES)
        return undefined;
    if (
        previousStat &&
        previousStat.mtimeMs === st.info.mtimeMs &&
        previousStat.size === st.info.size
    )
        return 'unchanged';

    let raw: unknown;
    try {
        raw = JSON.parse(await readBoundedRegularFileText(membersPath, MAX_SWARM_MEMBERS_BYTES));
    } catch {
        return undefined;
    }
    if (!isRecord(raw) || !isRecord(raw.members)) return undefined;

    const members: SwarmMember[] = [];
    for (const [name, entry] of Object.entries(raw.members)) {
        if (!isRecord(entry)) continue;
        if (name === 'coordinator' || entry.role === 'coordinator') continue;
        const id = stringField(entry.conversation_id)?.trim();
        if (!id || !isSafeAntigravityConversationId(id)) continue;

        const phase = (stringField(entry.phase) ?? '').toUpperCase();
        const desired = (stringField(entry.desired_state) ?? '').toUpperCase();
        const wakeMode = (stringField(entry.wake_mode) ?? '').toLowerCase();
        const isKilled =
            entry.killed === true ||
            phase === 'KILLED' ||
            desired === 'KILLED' ||
            phase === 'STOPPED' ||
            desired === 'STOPPED';
        const isIdle = SWARM_IDLE_WAKE_MODES.has(wakeMode);
        const state: SwarmMember['state'] = isKilled ? 'stopped' : isIdle ? 'idle' : 'running';
        const model =
            stringField(entry.applied_model) ??
            stringField(entry.model) ??
            stringField(entry.desired_model);
        members.push({ id, name, ...(model && { model }), state });
    }
    return { stat: st.info, members };
}
