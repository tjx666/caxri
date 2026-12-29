import { describe, expect, it, onTestFinished } from 'vitest';

import { CaxriDatabase } from '../index';
import { databaseBeforeMigration } from './session-relation-migration.fixture';

const MIGRATION_TAG = '0022_agent_session_usage_agent_session';

describe(`${MIGRATION_TAG} migration`, () => {
    it('preserves existing usage rows and indexes agent_session_id lookups', async () => {
        const path = await databaseBeforeMigration(MIGRATION_TAG, (database) => {
            database
                .prepare(
                    `INSERT INTO agent_session_usage
                        (provider, agent_session_id, session_id, project_id, terminal_id, cwd, bound_at)
                     VALUES
                        ('claude', 'agent-a', 'session-1', 'project-1', 'terminal-1', '/tmp/project-1', 1),
                        ('codex', 'agent-b', 'session-2', 'project-1', 'terminal-2', '/tmp/project-1', 2)`,
                )
                .run();
        });
        const upgraded = new CaxriDatabase(path);
        onTestFinished(() => upgraded.close());

        const rows = upgraded.database
            .prepare(
                `SELECT provider, agent_session_id FROM agent_session_usage ORDER BY bound_at ASC`,
            )
            .all();
        expect(rows).toEqual([
            { provider: 'claude', agent_session_id: 'agent-a' },
            { provider: 'codex', agent_session_id: 'agent-b' },
        ]);

        const plan = upgraded.database
            .prepare(
                `EXPLAIN QUERY PLAN
                 SELECT DISTINCT agent_session_id
                 FROM agent_session_usage
                 WHERE agent_session_id IN ('agent-a', 'agent-b')`,
            )
            .all() as Array<{ detail: string }>;
        expect(plan.map((step) => step.detail).join('\n')).toContain(
            'agent_session_usage_agent_session',
        );
    });
});
