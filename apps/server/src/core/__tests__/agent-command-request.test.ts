import type { CommandExecutionContext } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { agentCommandRequest, sessionImportRequest } from '../agent-command-request';
import type { AgentEndpointRegistry } from '../agent-endpoints/registry';

const contextFor = (kind: string, projectIds: string[] = []): CommandExecutionContext =>
    ({ principal: { kind, projectIds } }) as unknown as CommandExecutionContext;

const request = {
    method: 'session.importConversation',
    params: { provider: 'codex', agentSessionId: 'conversation-1' },
} as const;

describe('sessionImportRequest', () => {
    it("binds an Agent's import to its own Project scope", () => {
        expect(sessionImportRequest(request, contextFor('agent', ['project-1']))).toEqual({
            method: 'session.importConversationInternal',
            params: { ...request.params, projectScope: ['project-1'] },
        });
    });

    it('leaves the owner clients unscoped', () => {
        for (const kind of ['desktop', 'human-cli'])
            expect(sessionImportRequest(request, contextFor(kind)).params).toMatchObject({
                projectScope: null,
            });
    });

    it('refuses every other principal', () => {
        for (const kind of ['delegation-client', 'extension', 'paired-device'])
            expect(() => sessionImportRequest(request, contextFor(kind, ['project-1']))).toThrow(
                /owner or an Agent/,
            );
    });
});

describe('agentCommandRequest', () => {
    it('routes a transcript read to its own internal method with the cursor, never to the answer read', () => {
        const context = contextFor('human-cli');
        expect(
            agentCommandRequest(
                {
                    method: 'agent.delegation.transcript',
                    params: { delegationId: 'task-1', after: 'cursor' },
                },
                context,
                'request-1',
                {} as AgentEndpointRegistry,
            ),
        ).toEqual({
            method: 'agent.delegation.transcriptInternal',
            params: {
                principal: context.principal,
                callerTerminalId: undefined,
                delegationId: 'task-1',
                after: 'cursor',
            },
        });
    });
});

describe('agentCommandRequest for the questions of a delegated Agent', () => {
    const context = {
        principal: {
            kind: 'agent',
            id: 'agent',
            endpointId: 'agent',
            generation: 1,
            projectIds: [],
        },
    } as unknown as CommandExecutionContext;
    const endpoints = {
        context: () => ({ endpoint: { terminalId: 'terminal-1' } }),
    } as unknown as AgentEndpointRegistry;
    const authority = { principal: context.principal, callerTerminalId: 'terminal-1' };

    it.each([
        ['agent.delegation.ask', 'agent.delegation.askInternal', { text: 'Synthetic' }],
        [
            'agent.delegation.askWait',
            'agent.delegation.askWaitInternal',
            { questionId: 'question-1', timeoutMs: 1000 },
        ],
        [
            'agent.delegation.askCancel',
            'agent.delegation.askCancelInternal',
            { questionId: 'question-1' },
        ],
        [
            'agent.delegation.questions',
            'agent.delegation.questionsInternal',
            { delegationId: 'task-1' },
        ],
        [
            'agent.delegation.answer',
            'agent.delegation.answerInternal',
            { delegationId: 'task-1', questionId: 'question-1', text: 'Synthetic' },
        ],
        [
            'agent.delegation.approve',
            'agent.delegation.approveInternal',
            { delegationId: 'task-1', requestId: 'request-1', decision: 'accept' },
        ],
        [
            'agent.delegation.history',
            'agent.delegation.historyInternal',
            { query: 'retry', outcome: 'completed', limit: 5 },
        ],
        [
            'agent.delegation.redirect',
            'agent.delegation.redirectInternal',
            { delegationId: 'task-1', operationId: 'op-12345', text: 'Synthetic' },
        ],
    ] as const)('routes %s to %s with the caller authority', (method, internal, parameters) => {
        expect(
            agentCommandRequest(
                { method, params: parameters } as never,
                context,
                'request-1',
                endpoints,
            ),
        ).toEqual({ method: internal, params: { ...authority, ...parameters } });
    });

    it('routes a relay into another Session with the caller Terminal, and Session management beside it', () => {
        const route = (method: string, parameters: Record<string, string>) =>
            agentCommandRequest(
                { method, params: parameters } as never,
                context,
                'request-1',
                endpoints,
            );
        expect(route('agent.session.send', { sessionId: 'session-2', text: 'Synthetic' })).toEqual({
            method: 'agent.session.sendInternal',
            params: { ...authority, sessionId: 'session-2', text: 'Synthetic' },
        });
        expect(route('agent.session.archive', { sessionId: 'session-2' })).toEqual({
            method: 'agent.session.manageInternal',
            params: { ...authority, sessionId: 'session-2', operation: { action: 'archive' } },
        });
        expect(
            route('agent.session.transcript', { sessionId: 'session-2', after: 'cursor' }),
        ).toEqual({
            method: 'agent.session.transcriptInternal',
            params: { ...authority, sessionId: 'session-2', after: 'cursor' },
        });
    });

    it('refuses an agent session command from anyone but an Agent', () => {
        expect(() =>
            agentCommandRequest(
                { method: 'agent.session.send', params: { sessionId: 's', text: 'x' } } as never,
                contextFor('human-cli'),
                'request-1',
                endpoints,
            ),
        ).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    });

    it('refuses a history read from an Agent whose Endpoint expired before any handler runs', () => {
        const expired = {
            context: () => {
                throw new Error('Agent Endpoint expired');
            },
        } as unknown as AgentEndpointRegistry;

        expect(() =>
            agentCommandRequest(
                { method: 'agent.delegation.history', params: { limit: 20 } } as never,
                context,
                'request-1',
                expired,
            ),
        ).toThrow(/expired/u);
    });
});

describe('agentCommandRequest for a delegation by folder', () => {
    const endpoints = {
        context: () => ({ endpoint: { terminalId: 'terminal-1' } }),
    } as unknown as AgentEndpointRegistry;
    const byPath = {
        method: 'agent.delegation.create',
        params: {
            projectPath: '/work/other-repo',
            newSession: true,
            title: 'Fix login retry',
            provider: 'claude',
            prompt: 'Synthetic',
        },
    } as never;

    it.each(['agent', 'human-cli', 'desktop'])(
        'forwards a folder from %s without a Project scope check',
        (kind) => {
            const routed = agentCommandRequest(
                byPath,
                contextFor(kind, ['project-1']),
                'request-1',
                endpoints,
            );

            expect(routed.method).toBe('agent.delegation.createInternal');
            expect(routed.params).toMatchObject({
                input: { projectPath: '/work/other-repo' },
            });
        },
    );

    it.each(['delegation-client', 'paired-device', 'extension'])(
        'refuses a folder from %s, which must never add a Project',
        (kind) => {
            expect(() =>
                agentCommandRequest(
                    byPath,
                    contextFor(kind, ['project-1']),
                    'request-1',
                    endpoints,
                ),
            ).toThrow(/cannot add a Project/u);
        },
    );
});

describe('agentCommandRequest for an external delegation client', () => {
    const endpoints = {} as unknown as AgentEndpointRegistry;
    const toOtherProject = {
        method: 'agent.delegation.create',
        params: {
            projectId: 'project-2',
            newSession: true,
            title: 'Fix login retry',
            provider: 'claude',
            prompt: 'Synthetic',
        },
    } as never;

    it('leaves the target Project to the delegation domain, which anchors the client on its Session', () => {
        const routed = agentCommandRequest(
            toOtherProject,
            contextFor('delegation-client', ['project-1']),
            'request-1',
            endpoints,
        );

        expect(routed.method).toBe('agent.delegation.createInternal');
        expect(routed.params).toMatchObject({ input: { projectId: 'project-2' } });
    });

    it.each(['paired-device', 'extension'])('keeps holding %s to its own Project scope', (kind) => {
        expect(() =>
            agentCommandRequest(
                toOtherProject,
                contextFor(kind, ['project-1']),
                'request-1',
                endpoints,
            ),
        ).toThrow();
    });
});
