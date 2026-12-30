import { describe, expect, it, onTestFinished } from 'vitest';

import { CaxriDatabase } from '../index';
import { databaseBeforeMigration } from './session-relation-migration.fixture';

const MIGRATION_TAG = '0023_session_detached_at';

const columns =
    'id, project_id, created_at, last_visited_at, session_activity_at, session_activity_reason, title, created_by_session_id, created_by_relation';

describe(`${MIGRATION_TAG} migration`, () => {
    it('adds detached_at to sessions and persists permanent detach without clearing creator history', async () => {
        const path = await databaseBeforeMigration(MIGRATION_TAG, (database) => {
            database.exec(`
                INSERT INTO projects (id, root_path, title, created_at, last_visited_at)
                    VALUES ('project-1', '/tmp/caxri-detached-project', 'Project', 1, 1);
                INSERT INTO sessions (${columns}) VALUES
                    ('parent', 'project-1', 1, 1, 1, 'created', 'Parent', NULL, NULL),
                    ('child', 'project-1', 2, 2, 2, 'created', 'Child', 'parent', 'delegated');
            `);
        });

        const upgraded = new CaxriDatabase(path);
        onTestFinished(() => upgraded.close());

        expect(upgraded.getSession('child')?.detachedAt).toBeUndefined();

        expect(upgraded.createdSessions.detach('child', 5000)).toBe(true);
        expect(upgraded.createdSessions.detach('child', 6000)).toBe(false);

        const detached = upgraded.getSession('child')!;
        expect(detached.detachedAt).toBe(5000);
        expect(detached.createdBySessionId).toBe('parent');
        expect(detached.createdByRelation).toBe('delegated');
    });
});
