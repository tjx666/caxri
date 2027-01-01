import { describe, expect, it, onTestFinished } from 'vitest';

import { CaxriDatabase, touchSessionUserMessage } from '../index';
import { databaseBeforeMigration } from './session-relation-migration.fixture';

const MIGRATION_TAG = '0024_session_last_user_message_at';

const columns =
    'id, project_id, created_at, last_visited_at, session_activity_at, session_activity_reason, turn_started_at, title, agent_activity_state';

describe(`${MIGRATION_TAG} migration`, () => {
    it('backfills last_user_message_at from turn_started_at and updates it only on user submissions', async () => {
        const path = await databaseBeforeMigration(MIGRATION_TAG, (database) => {
            database.exec(`
                INSERT INTO projects (id, root_path, title, created_at, last_visited_at)
                    VALUES ('project-1', '/tmp/caxri-recent-chatted-project', 'Project', 1, 1);
                INSERT INTO sessions (${columns}) VALUES
                    ('had-turn', 'project-1', 1, 1, 60, 'agent_completed', 50, 'Had Turn', 'completed'),
                    ('never-chatted', 'project-1', 1, 1, 20, 'agent_started', NULL, 'Never Chatted', 'idle');
            `);
        });

        const upgraded = new CaxriDatabase(path);
        onTestFinished(() => upgraded.close());

        expect(upgraded.getSession('had-turn')?.lastUserMessageAt).toBe(50);
        expect(upgraded.getSession('never-chatted')?.lastUserMessageAt).toBeUndefined();

        // Non-user activity does not stamp or advance `lastUserMessageAt`.
        upgraded.touchSessionActivity('never-chatted', 'agent_completed');
        expect(upgraded.getSession('never-chatted')?.lastUserMessageAt).toBeUndefined();

        // A user submission stamps `lastUserMessageAt` and advances it strictly monotonically.
        upgraded.touchSessionActivity('never-chatted', 'user_submission');
        const submittedAt = upgraded.getSession('never-chatted')?.lastUserMessageAt;
        expect(submittedAt).toBeDefined();

        touchSessionUserMessage(upgraded.database, 'never-chatted', submittedAt! - 10);
        expect(upgraded.getSession('never-chatted')?.lastUserMessageAt).toBe(submittedAt! + 1);

        touchSessionUserMessage(upgraded.database, 'never-chatted', submittedAt! + 100);
        expect(upgraded.getSession('never-chatted')?.lastUserMessageAt).toBe(submittedAt! + 100);
    });
});
