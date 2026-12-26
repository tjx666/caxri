import { describe, expect, it, onTestFinished } from 'vitest';

import { CaxriDatabase } from '../index';
import { databaseBeforeMigration } from './session-relation-migration.fixture';

const MIGRATION_TAG = '0020_html_renders';

describe(`${MIGRATION_TAG} migration`, () => {
    it('preserves existing Chat rows and enforces HTML render foreign keys and cascades', async () => {
        const path = await databaseBeforeMigration(MIGRATION_TAG, (database) => {
            database
                .prepare(
                    `INSERT INTO projects (id, root_path, title, created_at, last_visited_at)
                     VALUES ('project-1', '/tmp/project-1', 'Project 1', 1, 1)`,
                )
                .run();
            database
                .prepare(
                    `INSERT INTO sessions (id, project_id, created_at, last_visited_at, session_activity_at, session_activity_reason, title)
                     VALUES ('session-1', 'project-1', 1, 1, 1, 'created', 'Session 1')`,
                )
                .run();
            database
                .prepare(
                    `INSERT INTO terminals (id, session_id, kind, surface, cwd, title, order_index, last_process_state, created_at, updated_at)
                     VALUES ('terminal-1', 'session-1', 'codex', 'chat', '/tmp/project-1', 'Codex', 0, 'stopped', 1, 1)`,
                )
                .run();
            database
                .prepare(
                    `INSERT INTO agent_chat_versions (terminal_id, id, agent_session_id, anchor_turn_id, items_json, turns_json, created_at)
                     VALUES ('terminal-1', 'ver-1', 'sess-1', NULL, '[]', '[]', 1)`,
                )
                .run();
        });
        const upgraded = new CaxriDatabase(path);
        onTestFinished(() => upgraded.close());

        expect(upgraded.getTerminal('terminal-1')?.agentSessionId).toBeUndefined();

        const renderId = 'htmlr-0123456789abcdef01234567';
        upgraded.database
            .prepare(
                `INSERT INTO html_render_blobs (render_id, digest, byte_size, created_at)
                 VALUES (?, ?, 42, 10)`,
            )
            .run(renderId, 'a'.repeat(64));
        upgraded.database
            .prepare(
                `INSERT INTO agent_chat_html_renders (terminal_id, conversation_key, render_id, turn_id_hint, sequence, title, height, source_path, request_key, created_at)
                 VALUES ('terminal-1', 'sess-1', ?, 'turn-1', 1, 'Summary', 320, NULL, 'req-1', 10)`,
            )
            .run(renderId);
        upgraded.database
            .prepare(
                `INSERT INTO agent_chat_version_html_renders (terminal_id, version_id, render_id, title, height, sequence, created_at)
                 VALUES ('terminal-1', 'ver-1', ?, 'Summary', 320, 1, 10)`,
            )
            .run(renderId);

        // Deleting a referenced blob must fail while a live mount or archived version points to it.
        expect(() =>
            upgraded.database
                .prepare(`DELETE FROM html_render_blobs WHERE render_id = ?`)
                .run(renderId),
        ).toThrow(/FOREIGN KEY constraint failed/);

        // Deleting the archived version cascades its HTML render link without touching the live mount.
        upgraded.database
            .prepare(
                `DELETE FROM agent_chat_versions WHERE terminal_id = 'terminal-1' AND id = 'ver-1'`,
            )
            .run();
        expect(
            upgraded.database
                .prepare(`SELECT COUNT(*) AS count FROM agent_chat_version_html_renders`)
                .get(),
        ).toEqual({ count: 0 });
        expect(
            upgraded.database
                .prepare(`SELECT COUNT(*) AS count FROM agent_chat_html_renders`)
                .get(),
        ).toEqual({ count: 1 });

        // Deleting the Terminal cascades its live mount and leaves the blob row ready for GC.
        upgraded.database.prepare(`DELETE FROM terminals WHERE id = 'terminal-1'`).run();
        expect(
            upgraded.database
                .prepare(`SELECT COUNT(*) AS count FROM agent_chat_html_renders`)
                .get(),
        ).toEqual({ count: 0 });
        upgraded.database
            .prepare(`DELETE FROM html_render_blobs WHERE render_id = ?`)
            .run(renderId);
    });
});
