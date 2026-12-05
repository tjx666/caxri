import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fixture } from './chat-service-fixture';

describe('AgentChatService Antigravity tasks and background commands', () => {
    it('ends a turn whose command agy moved into its background task manager', async () => {
        const { service, terminal, until } = await fixture({ provider: 'antigravity' });
        await service.send(terminal.id, { text: 'run the build in the background task' });
        const done = await until((snapshot) => snapshot.turns.at(-1)?.status === 'completed');
        expect(done.activeTurnId).toBeUndefined();
    });

    it('rebuilds Antigravity subagent history from local .system_generated transcripts', async () => {
        const { agentEnvironment, service, terminal, until } = await fixture({
            provider: 'antigravity',
        });
        await service.send(terminal.id, { text: 'hello' });
        await until((snapshot) => snapshot.turns.at(-1)?.status === 'completed');

        const childId = 'subagent-history-1';
        const logsDirectory = join(
            agentEnvironment.homeDirectory,
            '.gemini',
            'antigravity-cli',
            'brain',
            childId,
            '.system_generated',
            'logs',
        );
        await mkdir(logsDirectory, { recursive: true });
        await writeFile(
            join(logsDirectory, 'transcript.jsonl'),
            `${JSON.stringify({
                step_index: 0,
                type: 'PLANNER_RESPONSE',
                status: 'DONE',
                content: 'Subagent finished inspection.',
            })}\n`,
            'utf8',
        );

        const taskSnapshot = await service.readTask(terminal.id, childId);
        expect(taskSnapshot.items).toEqual([
            expect.objectContaining({
                type: 'agentMessage',
                text: 'Subagent finished inspection.',
            }),
        ]);
    });
});
