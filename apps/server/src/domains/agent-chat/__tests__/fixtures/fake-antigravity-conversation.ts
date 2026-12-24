import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { ProtobufField } from '../../../agents/providers/antigravity/__tests__/fixtures/protobuf-encode.ts';
import {
    encodeMessage,
    varint,
} from '../../../agents/providers/antigravity/__tests__/fixtures/protobuf-encode.ts';

export interface FakeAntigravityPromptImage {
    mimeType: string;
    data: string;
}

function conversationPath(
    conversationHome: string | undefined,
    sessionId: string,
): string | undefined {
    return conversationHome
        ? path.join(
              conversationHome,
              '.gemini',
              'antigravity-cli',
              'conversations',
              `${sessionId}.db`,
          )
        : undefined;
}

/**
 * The update list split into prompts: each `user_message_chunk` starts one, as each prompt is one user step in `agy`.
 */
function promptsOf(
    updates: ReadonlyArray<Record<string, unknown>>,
): Array<{ text: string; updates: Array<Record<string, unknown>> }> {
    const prompts: Array<{ text: string; updates: Array<Record<string, unknown>> }> = [];
    for (const recorded of updates) {
        if (recorded.sessionUpdate === 'user_message_chunk') {
            const content = recorded.content as { text?: string } | undefined;
            prompts.push({ text: content?.text ?? '', updates: [] });
        }
        // Updates before the first prompt have no step to belong to; `agy` records none.
        prompts.at(-1)?.updates.push(recorded);
    }
    return prompts;
}

function imageExtension(mimeType: string): string {
    switch (mimeType) {
        case 'image/jpeg': {
            return 'jpg';
        }
        case 'image/gif': {
            return 'gif';
        }
        case 'image/webp': {
            return 'webp';
        }
        default: {
            return 'png';
        }
    }
}

function writeUploadedImage(
    conversationHome: string,
    sessionId: string,
    stepIndex: number,
    imageIndex: number,
    image: FakeAntigravityPromptImage,
): string {
    const uploadDirectory = path.join(
        conversationHome,
        '.gemini',
        'antigravity-cli',
        'brain',
        sessionId,
        '.user_uploaded',
    );
    fs.mkdirSync(uploadDirectory, { recursive: true });
    const filePath = path.join(
        uploadDirectory,
        `uploaded_media_${stepIndex}_${imageIndex}.${imageExtension(image.mimeType)}`,
    );
    fs.writeFileSync(filePath, Buffer.from(image.data, 'base64'));
    return filePath;
}

/**
 * Writes the conversation as `agy` 1.6.4's database: its tables, one user step per prompt with the prompt in
 * `gemini_coder.Step.user_input.query`, uploaded images saved under `brain/<sessionId>/.user_uploaded/` and referenced
 * by `UserInput.media.uri` (field 5) and `source_uri` (field 25) without `inline_data`, and a fake-only `fake_updates`
 * column holding the prompt's updates, so a cut copy replays exactly the prompts it kept.
 */
export function writeFakeAntigravityConversation(options: {
    conversationHome: string | undefined;
    sessionId: string;
    model: string;
    updates: ReadonlyArray<Record<string, unknown>>;
    promptImages: ReadonlyArray<readonly FakeAntigravityPromptImage[]>;
}): void {
    const conversationHome = options.conversationHome;
    const target = conversationPath(conversationHome, options.sessionId);
    if (!conversationHome || !target) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const partial = `${target}.fake-partial`;
    fs.rmSync(partial, { force: true });
    const database = new DatabaseSync(partial);
    try {
        database.exec(`
            CREATE TABLE trajectory_meta (trajectory_id text, cascade_id text, trajectory_type integer,
                source integer, PRIMARY KEY (trajectory_id));
            CREATE TABLE steps (idx integer, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0,
                has_subtrajectory numeric NOT NULL DEFAULT false, metadata blob, error_details blob,
                permissions blob, task_details blob, render_info blob, step_payload blob,
                step_format integer NOT NULL DEFAULT 0, fake_updates text, PRIMARY KEY (idx));
            CREATE TABLE gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx));
            CREATE TABLE executor_metadata (idx integer, data blob, PRIMARY KEY (idx));
        `);
        database
            .prepare('INSERT INTO trajectory_meta VALUES (?, ?, 4, 17)')
            .run(crypto.randomUUID(), options.sessionId);
        const step = database.prepare(
            'INSERT INTO steps (idx, step_type, status, metadata, step_payload, fake_updates) VALUES (?, 14, 3, ?, ?, ?)',
        );
        const generation = database.prepare(
            'INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)',
        );
        // Each step's time, which dates its usage; a rewrite dates every step now, which a fake can afford.
        const metadata = encodeMessage([[1, [[1, Math.floor(Date.now() / 1000)]]]]);
        const prompts = promptsOf(options.updates);
        for (const [index, recorded] of prompts.entries()) {
            const images = options.promptImages[index] ?? [];
            step.run(
                index,
                metadata,
                encodeMessage([
                    [
                        19,
                        [
                            [1, recorded.text],
                            ...images.map((image, imageIndex): ProtobufField => {
                                const uploadedPath = writeUploadedImage(
                                    conversationHome,
                                    options.sessionId,
                                    index,
                                    imageIndex,
                                    image,
                                );
                                return [
                                    9,
                                    [
                                        [1, image.mimeType],
                                        [5, uploadedPath],
                                        [25, uploadedPath],
                                    ],
                                ];
                            }),
                        ],
                    ],
                ]),
                JSON.stringify(recorded.updates),
            );
        }
        // Each prompt's token usage, as the `session/prompt` result reports it, so Usage and the status bar read this
        // conversation as they read a real one.
        for (const index of prompts.keys()) {
            const usage = encodeMessage([
                [
                    1,
                    [
                        [
                            4,
                            [
                                [1, 1318],
                                [2, 800],
                                [3, 100],
                            ],
                        ],
                        [19, options.model],
                    ],
                ],
                [2, Uint8Array.from(varint(index))],
            ]);
            generation.run(index, usage, usage.length);
        }
    } finally {
        database.close();
    }
    fs.renameSync(partial, target);
}

/**
 * The updates of a conversation only the database holds: one Server Core copied, which has no update list yet.
 */
export function readFakeAntigravityConversation(
    conversationHome: string | undefined,
    sessionId: string,
): Array<Record<string, unknown>> | undefined {
    const source = conversationPath(conversationHome, sessionId);
    if (!source || !fs.existsSync(source)) return undefined;
    const database = new DatabaseSync(source, { readOnly: true });
    try {
        const rows = database
            .prepare('SELECT fake_updates FROM steps ORDER BY idx')
            .all() as Array<{
            fake_updates: string;
        }>;
        return rows.flatMap(
            (row) => JSON.parse(row.fake_updates) as Array<Record<string, unknown>>,
        );
    } finally {
        database.close();
    }
}
