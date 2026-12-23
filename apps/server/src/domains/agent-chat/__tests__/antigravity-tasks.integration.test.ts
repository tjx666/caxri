import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fixture } from './chat-service-fixture';

describe('AgentChatService Antigravity tasks and background commands', () => {
    it('ends a turn whose command agy moved into its background task manager and projects it as a shell task', async () => {
        const { service, terminal, until } = await fixture({ provider: 'antigravity' });
        await service.send(terminal.id, { text: 'run the build in the background task' });
        const done = await until((snapshot) => snapshot.turns.at(-1)?.status === 'completed');
        expect(done.activeTurnId).toBeUndefined();
        const command = done.items.find((item) => item.type === 'command');
        expect(command).toMatchObject({ status: 'running' });
        expect(done.tasks).toEqual([
            expect.objectContaining({
                id: command?.id,
                itemId: command?.id,
                kind: 'shell',
                status: 'running',
                isBackground: true,
                canStop: false,
            }),
        ]);
        const taskSnapshot = await service.readTask(terminal.id, command!.id);
        expect(taskSnapshot.output).toBeDefined();
    });

    it('keeps a daemon command running in snapshot.tasks and on the timeline after its turn completes', async () => {
        const { service, terminal, until } = await fixture({ provider: 'antigravity' });
        await service.send(terminal.id, { text: 'run the build in the background as a daemon' });
        const done = await until((snapshot) => snapshot.turns.at(-1)?.status === 'completed');
        const command = done.items.find((item) => item.type === 'command');
        expect(command).toMatchObject({ status: 'running' });
        expect(done.tasks).toEqual([
            expect.objectContaining({
                id: command?.id,
                itemId: command?.id,
                kind: 'shell',
                status: 'running',
                isBackground: true,
                canStop: false,
            }),
        ]);
    });

    it('releases a held turn, tails task logs, and settles a background shell confirmed via transcript.jsonl', async () => {
        const { agentEnvironment, database, service, terminal, until } = await fixture({
            provider: 'antigravity',
        });
        await service.send(terminal.id, { text: 'run the build in the background forever' });
        const running = await until(
            (snapshot) =>
                snapshot.items.some(
                    (item) => item.type === 'agentMessage' && item.text === 'Started the build.',
                ) && snapshot.tasks?.some((task) => task.kind === 'shell') === true,
        );
        // Turn is still held until transcript.jsonl confirms the background task manager adopted it.
        expect(running.activeTurnId).toBeDefined();
        const sessionId = database.getTerminal(terminal.id)?.agentSessionId;
        expect(sessionId).toBeTruthy();

        const brainRoot = join(
            agentEnvironment.homeDirectory,
            '.gemini',
            'antigravity-cli',
            'brain',
            sessionId!,
            '.system_generated',
        );
        await mkdir(join(brainRoot, 'logs'), { recursive: true });
        await mkdir(join(brainRoot, 'tasks'), { recursive: true });
        await writeFile(join(brainRoot, 'tasks', 'task-1.log'), 'building step 1\n', 'utf8');
        await appendFile(
            join(brainRoot, 'logs', 'transcript.jsonl'),
            `${JSON.stringify({
                step_index: 1,
                type: 'PLANNER_RESPONSE',
                tool_calls: [{ name: 'run_command', args: { CommandLine: '"npm run build"' } }],
            })}\n${JSON.stringify({
                step_index: 2,
                type: 'GENERIC',
                status: 'RUNNING',
                content: [
                    `Tool is running as a background task with task id: ${sessionId!}/task-1`,
                    'Task Description: npm run build',
                    `Task logs are available at: file://${join(brainRoot, 'tasks', 'task-1.log')}`,
                ].join('\n'),
            })}\n`,
            'utf8',
        );

        const released = await until((snapshot) => snapshot.turns.at(-1)?.status === 'completed');
        expect(released.activeTurnId).toBeUndefined();
        const shellTask = released.tasks?.find((task) => task.kind === 'shell');
        expect(shellTask).toMatchObject({ status: 'running', canStop: false });
        const liveOutput = await service.readTask(terminal.id, shellTask!.id);
        expect(liveOutput.output).toContain('building step 1');

        // Append final log output and settle the background task via SYSTEM_MESSAGE.
        await appendFile(join(brainRoot, 'tasks', 'task-1.log'), 'build complete\n', 'utf8');
        await appendFile(
            join(brainRoot, 'logs', 'transcript.jsonl'),
            `${JSON.stringify({
                step_index: 3,
                type: 'SYSTEM_MESSAGE',
                content: `[Message] sender=${sessionId!}/task-1 content=Task id "${sessionId!}/task-1" finished with result:\nDuration: 5s\nCommand exited with code 0.`,
            })}\n`,
            'utf8',
        );

        const settled = await until(
            (snapshot) =>
                snapshot.tasks?.find((task) => task.id === shellTask!.id)?.status === 'completed',
        );
        expect(settled.items.find((item) => item.id === shellTask!.itemId)).toMatchObject({
            status: 'completed',
        });
        const finalOutput = await service.readTask(terminal.id, shellTask!.id);
        expect(finalOutput.output).toBe('building step 1\nbuild complete\n');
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
