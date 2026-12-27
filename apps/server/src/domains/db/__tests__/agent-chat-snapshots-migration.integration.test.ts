import { describe, expect, it, onTestFinished } from 'vitest';

import { AgentChatStateModel, CaxriDatabase } from '../index';
import { databaseBeforeMigration } from './session-relation-migration.fixture';

const MIGRATION_TAG = '0021_agent_chat_snapshots';

describe(`${MIGRATION_TAG} migration`, () => {
    it('preserves existing Chat rows and cascades persisted tail snapshots with the Terminal', async () => {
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
        });
        const upgraded = new CaxriDatabase(path);
        onTestFinished(() => upgraded.close());
        const snapshots = new AgentChatStateModel(upgraded.database).snapshots;

        expect(upgraded.getTerminal('terminal-1')?.kind).toBe('codex');
        expect(snapshots.get('terminal-1')).toBeUndefined();

        snapshots.save('terminal-1', 'sess-1', '{"ok":true}', 10);
        expect(snapshots.get('terminal-1')).toEqual({
            agentSessionId: 'sess-1',
            snapshotJson: '{"ok":true}',
            updatedAt: 10,
        });

        snapshots.save('terminal-1', 'sess-2', '{"ok":false}', 20);
        expect(snapshots.get('terminal-1')).toEqual({
            agentSessionId: 'sess-2',
            snapshotJson: '{"ok":false}',
            updatedAt: 20,
        });

        snapshots.remove('terminal-1');
        expect(snapshots.get('terminal-1')).toBeUndefined();

        snapshots.save('terminal-1', 'sess-2', '{"ok":true}', 30);
        upgraded.database.prepare(`DELETE FROM terminals WHERE id = 'terminal-1'`).run();
        expect(snapshots.get('terminal-1')).toBeUndefined();
    });
});
