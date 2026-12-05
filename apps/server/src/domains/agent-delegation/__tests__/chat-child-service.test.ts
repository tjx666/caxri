import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CaxriError } from '@caxri/protocol';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { AgentDispatchService } from '../../agent-dispatch';
import { CaxriDatabase } from '../../db';
import type { DelegationChatTurn } from '../chat-child';
import { AgentDelegationService } from '../service';
import type { AgentDelegationServiceOptions } from '../service-options';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const owner = { principal: { kind: 'human-cli', id: 'owner' } } as const;

async function fixture(
    overrides: Partial<AgentDelegationServiceOptions> = {},
    request: { surface?: 'chat' | 'pty'; provider?: 'antigravity' | 'claude' | 'grok' } = {},
) {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-delegation-chat-'));
    const database = new CaxriDatabase(join(directory, 'state.db'));
    onTestFinished(async () => {
        database.close();
        await rm(directory, { recursive: true, force: true });
    });
    const project = database.createProject(directory);
    const { session, terminal } = database.createSession(project.id, 'claude');
    const start = vi.fn<AgentDispatchService['start']>((_id, _principal, _input, options) => {
        options?.prepared(terminal!);
        return Promise.resolve({ status: 'running' } as Awaited<
            ReturnType<AgentDispatchService['start']>
        >);
    });
    const resume = vi.fn<AgentDispatchService['resume']>();
    let turn: DelegationChatTurn = { status: 'running' };
    const service = new AgentDelegationService({
        database,
        dispatch: { start, resume },
        userDataPath: directory,
        launchSettings: () => ({ executable: 'claude', args: ['--model', 'sonnet'] }),
        verifyLaunch: () => Promise.resolve(),
        readTranscript: vi.fn<AgentDelegationServiceOptions['readTranscript']>(),
        opensAgentsInChat: () => true,
        hasAgentChat: () => true,
        isChatTerminal: () => true,
        readChatTurn: () => turn,
        ...overrides,
    });
    onTestFinished(() => service.close());
    const id = randomUUID();
    await service.create(id, owner, {
        projectId: project.id,
        sessionId: session.id,
        provider: 'claude',
        prompt: 'Synthetic private task',
        ...request,
    });
    return {
        database,
        id,
        input: { projectId: project.id, sessionId: session.id, provider: 'claude' as const },
        resume,
        service,
        start,
        terminal: terminal!,
        setTurn: (next: DelegationChatTurn) => {
            turn = next;
        },
    };
}

describe('AgentDelegationService with a Chat child', () => {
    it('opens the child as a Chat, binds its launch, and collects the answer from the Chat', async () => {
        const f = await fixture();
        const options = f.start.mock.lastCall?.[3];
        const stored = f.database.agentDelegations.get(f.id)!;
        const pointer = options?.initialPrompt ?? '';
        expect(options).toMatchObject({ surface: 'chat', delegationId: f.id });
        expect(options?.assignedAgentSessionId).toBe(stored.providerSessionId);
        expect(digest(pointer)).toBe(stored.promptDigest);
        expect(options?.launch.args).not.toContain(pointer);

        f.service.bindChatLaunch(f.terminal.id, 'chat-launch', f.id);
        expect(f.database.agentDelegations.get(f.id)?.launchId).toBe('chat-launch');
        const signal = {
            terminalId: f.terminal.id,
            launchId: 'chat-launch',
            provider: 'claude' as const,
            agentSessionId: stored.providerSessionId,
            agentTurnId: 'turn',
        };
        f.service.observe({ ...signal, phase: 'turnStarted', agentPromptDigest: digest(pointer) });
        expect(f.service.status(f.id, owner).status).toBe('running');
        f.service.observe({
            ...signal,
            phase: 'turnFinished',
            agentResponseDigest: digest('Answer'),
        });
        f.setTurn({
            status: 'finished',
            outcome: 'completed',
            answer: { id: 'item', text: 'Answer' },
            isTruncated: false,
        });
        const result = await f.service.result(f.id, owner);
        expect(result.receipt.status).toBe('completed');
        expect(result.answer?.text).toBe('Answer');
    });

    it('opens an Antigravity child as a Chat and collects its answer once the turn ends', async () => {
        const f = await fixture({}, { provider: 'antigravity' });
        const options = f.start.mock.lastCall?.[3];
        const pointer = options?.initialPrompt ?? '';
        expect(options).toMatchObject({ surface: 'chat', delegationId: f.id });

        f.service.bindChatLaunch(f.terminal.id, 'chat-launch', f.id);
        // `agy acp` picks the conversation id itself; the Chat reports it before the first turn starts.
        const signal = {
            terminalId: f.terminal.id,
            launchId: 'chat-launch',
            provider: 'antigravity' as const,
            agentSessionId: 'agy-conversation',
        };
        f.service.observe({ ...signal, phase: 'sessionIdentified' });
        f.service.observe({
            ...signal,
            phase: 'turnStarted',
            agentTurnId: 'turn',
            agentPromptDigest: digest(pointer),
        });
        expect(f.service.status(f.id, owner).status).toBe('running');
        f.service.observe({ ...signal, phase: 'turnFinished', agentTurnId: 'turn' });
        f.setTurn({
            status: 'finished',
            outcome: 'completed',
            answer: { id: 'item', text: 'Answer' },
            isTruncated: false,
        });
        const result = await f.service.result(f.id, owner);
        expect(result.receipt.status).toBe('completed');
        expect(result.answer?.text).toBe('Answer');
    });

    it('refuses a Chat launch for a task that no longer owns it, and fences on any other launch', async () => {
        const f = await fixture();
        expect(() => f.service.bindChatLaunch(f.terminal.id, 'chat-launch', 'other')).toThrow(
            /no longer owns/u,
        );
        f.service.bindChatLaunch(f.terminal.id, 'chat-launch', f.id);
        f.service.bindChatLaunch(f.terminal.id, 'later-launch');
        expect(f.service.status(f.id, owner)).toMatchObject({
            status: 'interrupted',
            failure: 'target_changed',
        });
    });

    it('treats a person typing into the Chat once its task runs as a takeover', async () => {
        const f = await fixture();
        f.service.bindChatLaunch(f.terminal.id, 'chat-launch', f.id);
        const stored = f.database.agentDelegations.get(f.id)!;
        f.service.observe({
            terminalId: f.terminal.id,
            launchId: 'chat-launch',
            provider: 'claude',
            agentSessionId: stored.providerSessionId,
            agentTurnId: 'turn',
            phase: 'turnStarted',
            agentPromptDigest: stored.promptDigest,
        });
        f.service.interruptTerminal(f.terminal.id, true);
        expect(f.service.status(f.id, owner).status).not.toBe('running');
        expect(f.database.agentDelegations.get(f.id)?.hasHumanIntervention).toBe(true);
    });

    it('refuses to resume a completed child after a non-Client message took the Chat over', async () => {
        const f = await fixture();
        f.service.bindChatLaunch(f.terminal.id, 'chat-launch', f.id);
        const stored = f.database.agentDelegations.get(f.id)!;
        f.database.rebindAgentSession(f.terminal.id, 'claude', stored.providerSessionId!);
        const signal = {
            terminalId: f.terminal.id,
            launchId: 'chat-launch',
            provider: 'claude' as const,
            agentSessionId: stored.providerSessionId,
            agentTurnId: 'turn',
        };
        f.service.observe({
            ...signal,
            phase: 'turnStarted',
            agentPromptDigest: stored.promptDigest,
        });
        f.service.observe({
            ...signal,
            phase: 'turnFinished',
            agentResponseDigest: digest('Answer'),
        });
        f.setTurn({
            status: 'finished',
            outcome: 'completed',
            answer: { id: 'item', text: 'Answer' },
            isTruncated: false,
        });
        expect((await f.service.result(f.id, owner)).receipt.status).toBe('completed');

        // What `ChatDelegationHooks.humanInput` does when a Git review send reaches the Chat through `send`.
        f.service.interruptTerminal(f.terminal.id, true);
        expect(
            await f.service.create(randomUUID(), owner, {
                ...f.input,
                prompt: 'Synthetic resumed task',
                resumeFrom: f.id,
            }),
        ).toMatchObject({ status: 'failed', failure: 'human_input' });
        expect(f.resume).not.toHaveBeenCalled();
    });

    it('opens a Chat child even when its provider has lifecycle hooks off', async () => {
        const f = await fixture({ hasLifecycleHooks: () => false });
        expect(f.service.status(f.id, owner).failure).toBeUndefined();
        expect(f.start.mock.lastCall?.[3]).toMatchObject({ surface: 'chat' });
    });
});

describe('AgentDelegationService with a Terminal child', () => {
    it('fails the task before launch when its provider has lifecycle hooks off', async () => {
        const hasLifecycleHooks = vi.fn(() => false);
        const f = await fixture({ hasLifecycleHooks, opensAgentsInChat: () => false });
        expect(f.service.status(f.id, owner)).toMatchObject({
            status: 'failed',
            failure: 'hooks_required',
        });
        expect(hasLifecycleHooks).toHaveBeenCalledWith('claude');
        expect(f.start).not.toHaveBeenCalled();
    });

    it('refuses a launch whose provider turned its hooks off, even with a hook token from another provider', async () => {
        let hasHooks = true;
        const f = await fixture({
            hasLifecycleHooks: () => hasHooks,
            opensAgentsInChat: () => false,
        });
        hasHooks = false;
        expect(() =>
            f.service.bindEnvironment(
                f.terminal.id,
                'launch',
                { CAXRI_HOOK_TOKEN: 'synthetic' },
                f.id,
            ),
        ).toThrow(/requires active lifecycle hooks/u);
    });
});

describe('AgentDelegationService with a forced surface', () => {
    it('opens a forced Terminal child on the PTY while Chat is on and reports it on the receipt', async () => {
        const f = await fixture({}, { surface: 'pty' });
        expect(f.start.mock.lastCall?.[3]).not.toHaveProperty('surface');
        expect(f.service.status(f.id, owner)).toMatchObject({ surface: 'pty' });
    });

    it('opens a forced Chat child with the setting off and reports it on the receipt', async () => {
        const f = await fixture({ opensAgentsInChat: () => false }, { surface: 'chat' });
        expect(f.start.mock.lastCall?.[3]).toMatchObject({ surface: 'chat' });
        expect(f.service.status(f.id, owner)).toMatchObject({ surface: 'chat' });
    });

    it('reports the surface a defaulted child resolved to, not the request', async () => {
        const chat = await fixture();
        expect(chat.service.status(chat.id, owner).surface).toBe('chat');
        const terminal = await fixture({ opensAgentsInChat: () => false });
        expect(terminal.service.status(terminal.id, owner).surface).toBe('pty');
    });

    it('fails a child refused at Terminal capacity as capacity_exhausted, not launch_failed', async () => {
        const refused = vi.fn<AgentDispatchService['start']>(() =>
            Promise.reject(
                new CaxriError('CAPACITY', 'Caxri supports at most 32 running Terminals', {
                    terminalLimit: 'global',
                    limit: 32,
                }),
            ),
        );
        const chat = await fixture({ dispatch: { start: refused, resume: vi.fn() } });
        expect(chat.service.status(chat.id, owner)).toMatchObject({
            status: 'failed',
            failure: 'capacity_exhausted',
        });

        // A full pane layout is `CAPACITY` too, but closing a Terminal would not free it.
        const paneFull = vi.fn<AgentDispatchService['start']>(() =>
            Promise.reject(new CaxriError('CAPACITY', 'No space for another visible Agent pane')),
        );
        const pane = await fixture({ dispatch: { start: paneFull, resume: vi.fn() } });
        expect(pane.service.status(pane.id, owner).failure).toBe('launch_failed');

        const failed = vi.fn<AgentDispatchService['start']>(() =>
            Promise.resolve({
                status: 'failed',
                failure: { code: 'CAPACITY', reason: 'launch_failed' },
            } as Awaited<ReturnType<AgentDispatchService['start']>>),
        );
        const terminal = await fixture(
            { dispatch: { start: failed, resume: vi.fn() } },
            { surface: 'pty' },
        );
        expect(terminal.service.status(terminal.id, owner)).toMatchObject({
            status: 'failed',
            failure: 'capacity_exhausted',
        });
    });

    it('fails a forced Terminal child as hooks_required when its hooks are off', async () => {
        const f = await fixture({ hasLifecycleHooks: () => false }, { surface: 'pty' });
        expect(f.service.status(f.id, owner)).toMatchObject({
            status: 'failed',
            failure: 'hooks_required',
        });
    });

    it('refuses a forced Chat the provider cannot carry before any task is recorded', async () => {
        await expect(fixture({}, { provider: 'grok', surface: 'chat' })).rejects.toMatchObject({
            code: 'UNAVAILABLE',
            details: { reason: 'forced_chat_unavailable' },
        });
    });

    it('refuses a forced Chat without an Agent Chat service', async () => {
        await expect(
            fixture({ hasAgentChat: () => false }, { surface: 'chat' }),
        ).rejects.toMatchObject({ details: { reason: 'forced_chat_unavailable' } });
    });

    it('treats a replay with a different surface as another request', async () => {
        const f = await fixture({}, { surface: 'pty' });
        await expect(
            f.service.create(f.id, owner, {
                ...f.input,
                prompt: 'Synthetic private task',
                surface: 'chat',
            }),
        ).rejects.toMatchObject({ code: 'CONFLICT' });
    });
});
