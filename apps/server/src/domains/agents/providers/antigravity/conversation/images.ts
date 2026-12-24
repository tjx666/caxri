import { Buffer } from 'node:buffer';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { AgentChatImageMediaType } from '@caxri/protocol';
import { agentChatImageMediaTypeSchema, MAX_AGENT_CHAT_IMAGE_BYTES } from '@caxri/protocol';
import Database from 'better-sqlite3';

import type { AgentEnvironment } from '../../../contract';
import { isOpaqueAgentSessionId } from '../../../contract';
import type { AgentTranscriptLocation } from '../../../transcript-security';
import { openSafeAgentTranscript } from '../../../transcript-security';
import { classifyAntigravityReadFailure } from '../conversation-database';
import { clearStoreReadFailure, reportStoreReadFailure } from '../diagnostics/store-read-failures';
import { antigravityConversationPath, antigravityStateDirectory } from '../paths';
import { decodeWireFields, wireMessage, wireString } from '../protobuf-wire';

const STEP_TYPE_USER_INPUT = 14;
const MAX_STEPS = 50_000;
const STEP_USER_INPUT_FIELD = 19;
const USER_INPUT_MEDIA_FIELD = 9;
const USER_MEDIA_MIME_TYPE_FIELD = 1;
const USER_MEDIA_INLINE_DATA_FIELD = 2;
const USER_MEDIA_URI_FIELD = 5;
const USER_MEDIA_SOURCE_URI_FIELD = 25;
const USER_UPLOADED_DIRECTORY = '.user_uploaded';
const READ_CHUNK_BYTES = 64 * 1024;
const CONVERSATION_UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

interface BrainRoots {
    canonical: string;
    candidates: string[];
}

type AntigravityUserMedia =
    | { kind: 'inline'; mediaType: AgentChatImageMediaType; bytes: Uint8Array }
    | {
          kind: 'uploadedFile';
          mediaType: AgentChatImageMediaType;
          location: AgentTranscriptLocation;
      };

function blob(value: unknown): Uint8Array | undefined {
    return value instanceof Uint8Array ? value : undefined;
}

function readConversationDatabase<T>(
    path: string,
    read: (database: Database.Database) => T,
): T | undefined {
    let database: Database.Database | undefined;
    try {
        database = new Database(path, { fileMustExist: true, readonly: true });
        const value = read(database);
        clearStoreReadFailure('conversation');
        return value;
    } catch (error) {
        const reason = classifyAntigravityReadFailure(error, path);
        if (reason !== 'missing') reportStoreReadFailure('conversation', reason);
        return undefined;
    } finally {
        database?.close();
    }
}

/**
 * Resolves Antigravity's `brain/` directory while refusing a symlinked root. Keeps both the configured and real path as
 * match candidates so macOS symlinked temp/home ancestors (for example `/var` to `/private/var`) still align.
 */
async function resolveBrainRoots(environment: AgentEnvironment): Promise<BrainRoots | undefined> {
    const canonical = resolve(antigravityStateDirectory(environment), 'brain');
    try {
        const stats = await lstat(canonical);
        if (stats.isSymbolicLink() || !stats.isDirectory()) return undefined;
        const candidates = [canonical];
        const real = await realpath(canonical);
        if (real !== canonical) candidates.push(real);
        return { canonical, candidates };
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
        const candidates = [canonical];
        try {
            const realHome = await realpath(environment.homeDirectory);
            const fallback = resolve(realHome, '.gemini', 'antigravity-cli', 'brain');
            if (fallback !== canonical) candidates.push(fallback);
        } catch {
            // Leave only the canonical path when the home directory cannot be resolved.
        }
        return { canonical, candidates };
    }
}

/**
 * Maps a `UserInput.media` URI (`uri` or `source_uri`) to an anchored `brain/<ownerUuid>/.user_uploaded/<file>`
 * location. Rejects arbitrary disk paths, traversal segments, and files outside `.user_uploaded/`.
 */
function resolveUploadedImageLocation(
    uri: string,
    conversationId: string,
    brainRoots: BrainRoots | undefined,
): AgentTranscriptLocation | undefined {
    if (!uri || !brainRoots) return undefined;
    let rawPath = uri;
    if (uri.startsWith('file://')) {
        try {
            rawPath = fileURLToPath(uri);
        } catch {
            return undefined;
        }
    }
    if (!isAbsolute(rawPath) || rawPath.split(/[\\/]+/u).includes('..')) return undefined;
    const resolvedPath = resolve(rawPath);
    for (const root of brainRoots.candidates) {
        const relativePath = relative(root, resolvedPath);
        if (
            !relativePath ||
            relativePath === '..' ||
            relativePath.startsWith(`..${sep}`) ||
            isAbsolute(relativePath)
        )
            continue;
        const segments = relativePath.split(sep);
        if (segments.length !== 3) continue;
        const [ownerId, subdirectory, fileName] = segments;
        if (
            !isOpaqueAgentSessionId(ownerId) ||
            (ownerId !== conversationId && !CONVERSATION_UUID_PATTERN.test(ownerId))
        )
            continue;
        if (subdirectory !== USER_UPLOADED_DIRECTORY) continue;
        if (
            !fileName ||
            fileName === '.' ||
            fileName === '..' ||
            fileName.includes('/') ||
            fileName.includes('\\')
        )
            continue;
        const baseRoot = join(brainRoots.canonical, ownerId);
        const uploadRoot = join(baseRoot, USER_UPLOADED_DIRECTORY);
        return {
            anchorRoot: brainRoots.canonical,
            baseRoot,
            root: uploadRoot,
            path: join(uploadRoot, fileName),
        };
    }
    return undefined;
}

/**
 * Raster images attached to one `USER_INPUT` step (`UserInput.media`, field 9): legacy inline bytes (`inline_data`,
 * field 2) or `agy` 1.6.x uploaded files under `brain/<ownerUuid>/.user_uploaded/` (`uri` field 5 / `source_uri` field
 * 25). Non-image attachments and arbitrary URIs outside `.user_uploaded/` are skipped.
 */
function userStepImages(
    payload: Uint8Array,
    conversationId: string,
    brainRoots: BrainRoots | undefined,
): AntigravityUserMedia[] {
    const input = wireMessage(decodeWireFields(payload), STEP_USER_INPUT_FIELD);
    if (!input) return [];
    const images: AntigravityUserMedia[] = [];
    for (const field of input) {
        if (field.number !== USER_INPUT_MEDIA_FIELD || !field.bytes) continue;
        const media = decodeWireFields(field.bytes);
        const parsedMime = agentChatImageMediaTypeSchema.safeParse(
            wireString(media, USER_MEDIA_MIME_TYPE_FIELD),
        );
        if (!parsedMime.success) continue;
        const inlineData = media.find(
            (candidate) =>
                candidate.number === USER_MEDIA_INLINE_DATA_FIELD && candidate.bytes?.length,
        )?.bytes;
        if (inlineData) {
            images.push({ kind: 'inline', mediaType: parsedMime.data, bytes: inlineData });
            continue;
        }
        const uri =
            wireString(media, USER_MEDIA_URI_FIELD) ||
            wireString(media, USER_MEDIA_SOURCE_URI_FIELD);
        const location = resolveUploadedImageLocation(uri, conversationId, brainRoots);
        if (!location) continue;
        images.push({ kind: 'uploadedFile', mediaType: parsedMime.data, location });
    }
    return images;
}

async function readUploadedImageBytes(
    location: AgentTranscriptLocation,
): Promise<Buffer | undefined> {
    const opened = await openSafeAgentTranscript(location);
    if (!opened) return undefined;
    try {
        if (opened.stats.size === 0 || opened.stats.size > MAX_AGENT_CHAT_IMAGE_BYTES)
            return undefined;
        const chunks: Buffer[] = [];
        let total = 0;
        while (total <= MAX_AGENT_CHAT_IMAGE_BYTES) {
            const remaining = MAX_AGENT_CHAT_IMAGE_BYTES + 1 - total;
            const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, remaining));
            // eslint-disable-next-line no-await-in-loop -- reads sequentially from one bounded FileHandle.
            const { bytesRead } = await opened.handle.read(buffer, 0, buffer.length, null);
            if (bytesRead === 0) break;
            chunks.push(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
            total += bytesRead;
        }
        if (total === 0 || total > MAX_AGENT_CHAT_IMAGE_BYTES) return undefined;
        return Buffer.concat(chunks, total);
    } catch {
        return undefined;
    } finally {
        await opened.handle.close();
    }
}

/**
 * How many raster images each `USER_INPUT` step in the conversation carries, in prompt order. `agy acp`'s
 * `session/load` replays only text chunks for user messages, so the Chat reads the counts here to attach placeholders.
 * Structurally valid `.user_uploaded` references are counted without statting every file on replay, keeping sibling
 * image indices aligned even if an earlier file was removed from disk.
 */
export async function readAntigravityUserImageCounts(
    environment: AgentEnvironment,
    conversationId: string,
): Promise<number[] | undefined> {
    if (!isOpaqueAgentSessionId(conversationId)) return undefined;
    const brainRoots = await resolveBrainRoots(environment);
    return readConversationDatabase(
        antigravityConversationPath(environment, conversationId),
        (database) => {
            const rows = database
                .prepare(
                    `SELECT step_payload FROM steps
                    WHERE step_type = ${STEP_TYPE_USER_INPUT}
                    ORDER BY idx LIMIT ${MAX_STEPS}`,
                )
                .all() as Array<{ step_payload: unknown }>;
            return rows.map((row) => {
                const payload = blob(row.step_payload);
                return payload ? userStepImages(payload, conversationId, brainRoots).length : 0;
            });
        },
    );
}

/**
 * One raster image from the `promptIndex`th `USER_INPUT` step (0-based) of an Antigravity conversation, base64 encoded.
 * Returns `undefined` when the database or step is missing, and `null` when that step has no readable image at
 * `imageIndex`.
 */
export async function readAntigravityUserImage(
    environment: AgentEnvironment,
    conversationId: string,
    promptIndex: number,
    imageIndex: number,
): Promise<{ mediaType: AgentChatImageMediaType; data: string } | null | undefined> {
    if (
        !isOpaqueAgentSessionId(conversationId) ||
        !Number.isSafeInteger(promptIndex) ||
        promptIndex < 0 ||
        !Number.isSafeInteger(imageIndex) ||
        imageIndex < 0
    )
        return null;
    const brainRoots = await resolveBrainRoots(environment);
    const result = readConversationDatabase(
        antigravityConversationPath(environment, conversationId),
        (database) => {
            const row = database
                .prepare(
                    `SELECT step_payload FROM steps
                    WHERE step_type = ${STEP_TYPE_USER_INPUT}
                    ORDER BY idx LIMIT 1 OFFSET ?`,
                )
                .get(promptIndex) as { step_payload: unknown } | undefined;
            if (!row) return { status: 'missing' as const };
            const payload = blob(row.step_payload);
            const image = payload
                ? userStepImages(payload, conversationId, brainRoots)[imageIndex]
                : undefined;
            return image ? { status: 'found' as const, image } : { status: 'unavailable' as const };
        },
    );
    if (!result || result.status === 'missing') return undefined;
    if (result.status === 'unavailable') return null;
    const { image } = result;
    if (image.kind === 'inline') {
        return {
            mediaType: image.mediaType,
            data: Buffer.from(image.bytes).toString('base64'),
        };
    }
    const bytes = await readUploadedImageBytes(image.location);
    if (!bytes) return null;
    return {
        mediaType: image.mediaType,
        data: bytes.toString('base64'),
    };
}
