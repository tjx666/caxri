import { Buffer } from 'node:buffer';

import type { AgentChatImageMediaType } from '@caxri/protocol';
import { agentChatImageMediaTypeSchema } from '@caxri/protocol';
import Database from 'better-sqlite3';

import type { AgentEnvironment } from '../../../contract';
import { isOpaqueAgentSessionId } from '../../../contract';
import { classifyAntigravityReadFailure } from '../conversation-database';
import { clearStoreReadFailure, reportStoreReadFailure } from '../diagnostics/store-read-failures';
import { antigravityConversationPath } from '../paths';
import { decodeWireFields, wireMessage, wireString } from '../protobuf-wire';

const STEP_TYPE_USER_INPUT = 14;
const MAX_STEPS = 50_000;
const STEP_USER_INPUT_FIELD = 19;
const USER_INPUT_MEDIA_FIELD = 9;
const USER_MEDIA_MIME_TYPE_FIELD = 1;
const USER_MEDIA_INLINE_DATA_FIELD = 2;

interface AntigravityRawImage {
    mediaType: AgentChatImageMediaType;
    bytes: Uint8Array;
}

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
 * Inline raster images attached to one `USER_INPUT` step (`UserInput.media`, field 9). Non-image attachments and
 * path-only references without inline bytes are skipped: a stored URI is never read from disk.
 */
function userStepImages(payload: Uint8Array): AntigravityRawImage[] {
    const input = wireMessage(decodeWireFields(payload), STEP_USER_INPUT_FIELD);
    if (!input) return [];
    const images: AntigravityRawImage[] = [];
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
        if (!inlineData) continue;
        images.push({ mediaType: parsedMime.data, bytes: inlineData });
    }
    return images;
}

/**
 * How many inline raster images each `USER_INPUT` step in the conversation carries, in prompt order. `agy acp`'s
 * `session/load` replays only text chunks for user messages, so the Chat reads the counts here to attach placeholders.
 */
export function readAntigravityUserImageCounts(
    environment: AgentEnvironment,
    conversationId: string,
): number[] | undefined {
    if (!isOpaqueAgentSessionId(conversationId)) return undefined;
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
                return payload ? userStepImages(payload).length : 0;
            });
        },
    );
}

/**
 * One inline raster image from the `promptIndex`th `USER_INPUT` step (0-based) of an Antigravity conversation, base64
 * encoded. Returns `undefined` when the database or step is missing, and `null` when that step has no readable image at
 * `imageIndex`.
 */
export function readAntigravityUserImage(
    environment: AgentEnvironment,
    conversationId: string,
    promptIndex: number,
    imageIndex: number,
): { mediaType: AgentChatImageMediaType; data: string } | null | undefined {
    if (
        !isOpaqueAgentSessionId(conversationId) ||
        !Number.isSafeInteger(promptIndex) ||
        promptIndex < 0 ||
        !Number.isSafeInteger(imageIndex) ||
        imageIndex < 0
    )
        return null;
    return readConversationDatabase(
        antigravityConversationPath(environment, conversationId),
        (database) => {
            const row = database
                .prepare(
                    `SELECT step_payload FROM steps
                    WHERE step_type = ${STEP_TYPE_USER_INPUT}
                    ORDER BY idx LIMIT 1 OFFSET ?`,
                )
                .get(promptIndex) as { step_payload: unknown } | undefined;
            if (!row) return;
            const payload = blob(row.step_payload);
            const image = payload ? userStepImages(payload)[imageIndex] : undefined;
            if (!image) return null;
            return {
                mediaType: image.mediaType,
                data: Buffer.from(image.bytes).toString('base64'),
            };
        },
    );
}
