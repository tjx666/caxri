import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { TerminalRecord } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { ExternalStatusCliError } from '../../external-status/index';
import { SessionPullRequestService } from '../session-pull-requests';
import {
    gitSummary,
    pullRequestJson,
    session,
    temporaryDirectory,
    testLogger,
} from './session-pull-requests.fixture';

describe('SessionPullRequestService Antigravity discovery', () => {
    it('keeps a merged PR on an Antigravity Session after its worktree falls back to main', async () => {
        const home = await temporaryDirectory('caxri-session-pr-ag-');
        const agentSessionId = '22222222-3333-4444-8555-666666666666';
        const logDirectory = join(
            home,
            '.gemini',
            'antigravity-cli',
            'brain',
            agentSessionId,
            '.system_generated',
            'logs',
        );
        await mkdir(logDirectory, { recursive: true });
        await writeFile(
            join(logDirectory, 'transcript.jsonl'),
            `${[
                JSON.stringify({
                    step_index: 10,
                    type: 'PLANNER_RESPONSE',
                    tool_calls: [
                        { name: 'run_command', args: { CommandLine: '"gh pr create --fill"' } },
                    ],
                }),
                JSON.stringify({
                    step_index: 11,
                    type: 'GENERIC',
                    content: 'https://github.com/example/example/pull/19024',
                }),
            ].join('\n')}\n`,
        );
        const terminal = {
            id: 'terminal-ag',
            sessionId: 'session-ag',
            kind: 'antigravity',
            provider: 'antigravity',
            cwd: '/project',
            agentSessionId,
        } as unknown as TerminalRecord;
        const target = session({ id: 'session-ag', primaryAgentTerminalId: terminal.id });
        const gh = vi.fn((arguments_: readonly string[]) =>
            arguments_[1] === 'view'
                ? Promise.resolve(pullRequestJson({ state: 'MERGED' }))
                : Promise.resolve('[]'),
        );
        const service = new SessionPullRequestService(
            {
                getSession: (id) => (id === target.id ? target : undefined),
                getTerminal: (id) => (id === terminal.id ? terminal : undefined),
                listTerminals: () => [terminal],
                listVisibleSessions: () => [target],
            },
            {
                originFacts: {
                    githubRepository: () => Promise.resolve({ owner: 'example', repo: 'example' }),
                },
                summary: () => Promise.resolve(gitSummary('main')),
            },
            await testLogger(),
            (command, arguments_) =>
                command === 'gh'
                    ? gh(arguments_)
                    : Promise.reject(new ExternalStatusCliError('vc', 'other', 'unavailable')),
            { agentEnvironment: { homeDirectory: home, variables: {} } },
        );

        await service.refresh();

        expect(service.snapshot().pullRequests['session-ag']).toMatchObject({
            number: 19024,
            source: 'agent',
            state: 'merged',
        });
    });
});
