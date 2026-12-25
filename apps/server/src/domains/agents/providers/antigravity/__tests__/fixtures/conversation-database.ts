import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';

import { antigravityConversationPath, antigravityStateDirectory } from '../../paths';
import type { ProtobufField } from './protobuf-encode';
import { encodeMessage, varint } from './protobuf-encode';

/**
 * Writes synthetic Antigravity state with the schema and protobuf field numbers `agy` 1.4.11 uses (see
 * `conversation-database.ts`), so tests never read a real conversation.
 */

type Field = ProtobufField;

interface SyntheticMedia {
    mimeType: string;
    inlineData?: Uint8Array;
    uri?: string;
    sourceUri?: string;
}

interface SyntheticResponse {
    reply: string;
    /**
     * Seconds since the epoch when the step was created.
     */
    at?: number;
    /**
     * Seconds since the epoch when generation finished (`CortexStepMetadata.finished_generating_at`).
     */
    finishedGeneratingAt?: number;
    model?: string;
    timeToFirstTokenMs?: number;
    streamingDurationMs?: number;
    usage?: {
        input: number;
        output: number;
        cacheRead?: number;
        cacheWrite?: number;
        reasoning?: number;
    };
}

interface SyntheticTurn {
    prompt: string;
    media?: SyntheticMedia[];
    reply?: string;
    /**
     * Seconds since the epoch the user's step was created; the reply follows a second later.
     */
    at: number;
    finishedGeneratingAt?: number;
    model?: string;
    timeToFirstTokenMs?: number;
    streamingDurationMs?: number;
    usage?: {
        input: number;
        output: number;
        cacheRead?: number;
        cacheWrite?: number;
        reasoning?: number;
    };
    /**
     * Multiple planner responses within one turn (e.g. tool call followed by final answer). When set, takes precedence
     * over `reply`.
     */
    responses?: SyntheticResponse[];
}

export interface SyntheticConversation {
    id: string;
    cwd?: string;
    title?: string;
    /**
     * `CortexTrajectorySource`; 17 is the CLI, 16 a subagent.
     */
    source?: number;
    turns: SyntheticTurn[];
}

const timestamp = (seconds: number): Field[] => [[1, seconds]];
const duration = (milliseconds: number): Field[] => {
    const seconds = Math.floor(milliseconds / 1_000);
    const nanos = (milliseconds % 1_000) * 1_000_000;
    return [
        ...(seconds > 0 ? ([[1, seconds]] as Field[]) : []),
        ...(nanos > 0 ? ([[2, nanos]] as Field[]) : []),
    ];
};

export async function writeAntigravityConversation(
    home: string,
    conversation: SyntheticConversation,
): Promise<string> {
    const environment = { homeDirectory: home, variables: {} };
    const path = antigravityConversationPath(environment, conversation.id);
    await mkdir(join(antigravityStateDirectory(environment), 'conversations'), { recursive: true });
    const database = new Database(path);
    try {
        database.pragma('journal_mode = WAL');
        database.exec(`
            CREATE TABLE trajectory_meta (trajectory_id text, cascade_id text, trajectory_type integer,
                source integer, PRIMARY KEY (trajectory_id));
            CREATE TABLE steps (idx integer, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0,
                has_subtrajectory numeric NOT NULL DEFAULT false, metadata blob, error_details blob,
                permissions blob, task_details blob, render_info blob, step_payload blob,
                step_format integer NOT NULL DEFAULT 0, PRIMARY KEY (idx));
            CREATE TABLE gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx));
            CREATE TABLE executor_metadata (idx integer, data blob, PRIMARY KEY (idx));
        `);
        database
            .prepare('INSERT INTO trajectory_meta VALUES (?, ?, 4, ?)')
            .run(conversation.id, conversation.id, conversation.source ?? 17);
        const step = database.prepare(
            'INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, 3, ?, ?)',
        );
        const generation = database.prepare(
            'INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)',
        );
        let index = 0;
        let generationIndex = 0;
        for (const turn of conversation.turns) {
            const userMetadata: Field[] = [[1, timestamp(turn.at)]];
            const userInputFields: Field[] = [
                [1, turn.prompt],
                ...(turn.media ?? []).map((media): Field => [
                    9,
                    [
                        [1, media.mimeType],
                        ...(media.inlineData ? [[2, media.inlineData] as Field] : []),
                        ...(media.uri ? [[5, media.uri] as Field] : []),
                        ...(media.sourceUri ? [[25, media.sourceUri] as Field] : []),
                    ],
                ]),
            ];
            step.run(
                index,
                14,
                encodeMessage(userMetadata),
                encodeMessage([
                    [1, 14],
                    [5, userMetadata],
                    [19, userInputFields],
                ]),
            );
            index++;
            const responses: SyntheticResponse[] =
                turn.responses ??
                (turn.reply === undefined
                    ? []
                    : [
                          {
                              reply: turn.reply,
                              at: turn.at + 1,
                              ...(turn.finishedGeneratingAt !== undefined && {
                                  finishedGeneratingAt: turn.finishedGeneratingAt,
                              }),
                              ...(turn.model !== undefined && { model: turn.model }),
                              ...(turn.timeToFirstTokenMs !== undefined && {
                                  timeToFirstTokenMs: turn.timeToFirstTokenMs,
                              }),
                              ...(turn.streamingDurationMs !== undefined && {
                                  streamingDurationMs: turn.streamingDurationMs,
                              }),
                              ...(turn.usage !== undefined && { usage: turn.usage }),
                          },
                      ]);
            for (const response of responses) {
                const replyAt = response.at ?? turn.at + 1;
                const replyMetadata: Field[] = [
                    [1, timestamp(replyAt)],
                    ...(response.finishedGeneratingAt !== undefined
                        ? ([[7, timestamp(response.finishedGeneratingAt)]] as Field[])
                        : []),
                ];
                step.run(
                    index,
                    15,
                    encodeMessage(replyMetadata),
                    encodeMessage([
                        [1, 15],
                        [5, replyMetadata],
                        [
                            20,
                            [
                                [1, response.reply],
                                [3, 'synthetic thinking that is never indexed'],
                            ],
                        ],
                    ]),
                );
                if (response.usage) {
                    const chatModelFields: Field[] = [
                        [
                            4,
                            [
                                [1, 1318],
                                [2, response.usage.input],
                                [3, response.usage.output],
                                ...(response.usage.cacheWrite !== undefined
                                    ? ([[4, response.usage.cacheWrite]] as Field[])
                                    : []),
                                [5, response.usage.cacheRead ?? 0],
                                [9, response.usage.reasoning ?? 0],
                            ],
                        ],
                        ...(response.timeToFirstTokenMs !== undefined
                            ? ([[11, duration(response.timeToFirstTokenMs)]] as Field[])
                            : []),
                        ...(response.streamingDurationMs !== undefined
                            ? ([[12, duration(response.streamingDurationMs)]] as Field[])
                            : []),
                        [19, response.model ?? 'gemini-3-flash'],
                    ];
                    const data = encodeMessage([
                        [1, chatModelFields],
                        [2, Uint8Array.from(varint(index))],
                    ]);
                    generation.run(generationIndex++, data, data.length);
                }
                index++;
            }
        }
    } finally {
        database.close();
    }
    await writeAntigravitySummary(home, conversation);
    return path;
}

async function writeAntigravitySummary(home: string, conversation: SyntheticConversation) {
    const environment = { homeDirectory: home, variables: {} };
    const directory = antigravityStateDirectory(environment);
    await mkdir(directory, { recursive: true });
    const database = new Database(join(directory, 'conversation_summaries.db'));
    try {
        database.exec(`CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id text,
            title text NOT NULL DEFAULT "", preview text NOT NULL DEFAULT "",
            workspace_uris text NOT NULL, PRIMARY KEY (conversation_id))`);
        database
            .prepare(
                'INSERT OR REPLACE INTO conversation_summaries (conversation_id, title, preview, workspace_uris) VALUES (?, ?, ?, ?)',
            )
            .run(
                conversation.id,
                conversation.title ?? '',
                conversation.turns[0]?.prompt ?? '',
                JSON.stringify(conversation.cwd ? [pathToFileURL(conversation.cwd).href] : []),
            );
    } finally {
        database.close();
    }
}
