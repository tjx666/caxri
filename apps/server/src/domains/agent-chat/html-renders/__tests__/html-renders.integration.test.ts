import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentChatItem, AgentChatTurn, CommandExecutionContext } from '@caxri/protocol';
import { CaxriError, MOBILE_HTML_RENDER_CHUNK_LENGTH } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { agentCommandRequest } from '../../../../core/agent-command-request';
import { AgentEndpointRegistry } from '../../../../core/agent-endpoints/registry';
import type { ServerDomainService } from '../../../../core/domain-service';
import { readMobileAgentChatHtmlRenderChunk } from '../../../../core/mobile/html-renders/reader';
import { CaxriDatabase } from '../../../db';
import { htmlRenderConversationKey } from '../../../db/models/html-renders/model';
import { chatStateStore } from '../../chat-state-store';
import {
    commitHtmlRendersRewind,
    computeForkHtmlRenderCut,
    copyHtmlRendersForFork,
    linkHtmlRendersForRewindVersion,
    rebindHtmlRenderConversation,
    runHtmlRenderGarbageCollection,
} from '../lifecycle';
import { publishChatHtmlRender } from '../publish';
import { readChatHtmlRender } from '../read';
import { stampHtmlRendersOnOperations, stampHtmlRendersOnTurns } from '../stamp';
import { HtmlRenderBlobStore } from '../store';

const VALID_HTML = '<!doctype html><html><body><div id="kpi">42</div></body></html>';

function createFixture() {
    const root = mkdtempSync(join(tmpdir(), 'caxri-html-renders-'));
    const projectRoot = join(root, 'project');
    const userDataPath = join(root, 'user-data');
    mkdirSync(projectRoot, { recursive: true });
    mkdirSync(userDataPath, { recursive: true });

    const database = new CaxriDatabase(join(root, 'caxri.sqlite'));
    const store = new HtmlRenderBlobStore(userDataPath);
    const project = database.createProject(projectRoot);
    const { session } = database.createSession(project.id, null);
    const terminal = database.createTerminal(session.id, 'codex', projectRoot, 'chat');
    const logger = { write: vi.fn() } as unknown as StructuredLogger;

    const states = {
        activeTurnId: 'turn-1' as string | undefined,
        turns: [{ id: 'turn-1', status: 'running' }] as AgentChatTurn[],
        get(id: string) {
            if (id !== terminal.id) return;
            return {
                projection: {
                    get snapshot() {
                        return { activeTurnId: states.activeTurnId, turns: states.turns };
                    },
                    apply(
                        operations: ReadonlyArray<{
                            op: string;
                            state?: { turns?: AgentChatTurn[] };
                        }>,
                    ) {
                        for (const operation of operations) {
                            if (operation.op === 'state' && operation.state?.turns) {
                                states.turns = operation.state.turns;
                            }
                        }
                    },
                    flush: vi.fn(),
                },
            };
        },
    };

    const caller = {
        projectId: project.id,
        sessionId: session.id,
        terminalId: terminal.id,
        endpointId: 'ep-1',
        generation: 1,
    };

    return {
        root,
        projectRoot,
        database,
        store,
        project,
        session,
        terminal,
        logger,
        states,
        caller,
        cleanup() {
            database.close();
            rmSync(root, { recursive: true, force: true });
        },
    };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
});

function setup() {
    const fixture = createFixture();
    cleanups.push(() => fixture.cleanup());
    return fixture;
}

describe('HTML render publish, scoping, idempotency, and GC', () => {
    it('publishes valid HTML, deduplicates requestId, scopes sourcePath, and rejects invalid HTML', () => {
        const f = setup();
        const dotDotFile = join(f.projectRoot, '..report.html');
        const outsideFile = join(f.root, 'outside.html');
        writeFileSync(dotDotFile, VALID_HTML, 'utf8');
        writeFileSync(outsideFile, VALID_HTML, 'utf8');

        const first = publishChatHtmlRender(
            {
                database: f.database,
                logger: f.logger,
                states: f.states as never,
                store: f.store,
                now: () => 1000,
            },
            {
                caller: f.caller,
                html: VALID_HTML,
                title: 'KPI Card',
                height: 300,
                sourcePath: dotDotFile,
                requestId: 'req-1',
            },
        );
        expect(first.renderId).toMatch(/^htmlr-[\da-f]{24}$/u);

        const reused = publishChatHtmlRender(
            {
                database: f.database,
                logger: f.logger,
                states: f.states as never,
                store: f.store,
                now: () => 2000,
            },
            {
                caller: f.caller,
                html: VALID_HTML,
                title: 'KPI Card duplicate',
                sourcePath: outsideFile,
                requestId: 'req-1',
            },
        );
        expect(reused.renderId).toBe(first.renderId);

        const second = publishChatHtmlRender(
            {
                database: f.database,
                logger: f.logger,
                states: f.states as never,
                store: f.store,
                now: () => 3000,
            },
            {
                caller: f.caller,
                html: VALID_HTML,
                title: 'Outside source',
                sourcePath: outsideFile,
            },
        );
        const key = htmlRenderConversationKey(f.terminal.id, undefined);
        const mounts = chatStateStore(f.database).htmlRenders.listMounts(f.terminal.id, key);
        expect(mounts.map((mount) => mount.sourcePath)).toEqual([dotDotFile, null]);
        expect(
            readChatHtmlRender(
                { database: f.database, store: f.store },
                { terminalId: f.terminal.id, renderId: second.renderId },
            ).html,
        ).toBe(VALID_HTML);

        expect(() =>
            publishChatHtmlRender(
                {
                    database: f.database,
                    logger: f.logger,
                    states: f.states as never,
                    store: f.store,
                },
                {
                    caller: f.caller,
                    html: 'not html at all',
                    title: 'Bad',
                },
            ),
        ).toThrow(CaxriError);
    });

    it('rejects non-agent principals in agentCommandRequest', () => {
        const registry = new AgentEndpointRegistry('host-1');
        const humanContext: CommandExecutionContext = {
            capabilities: ['agents.render'],
            principal: { kind: 'human-cli', id: 'human-cli:default' },
        };
        expect(() =>
            agentCommandRequest(
                {
                    method: 'agent.htmlRender.create',
                    params: { html: VALID_HTML, title: 'Denied' },
                },
                humanContext,
                'req-1',
                registry,
            ),
        ).toThrow(/Only an Agent/);

        const begin = registry.begin({
            launchId: 'launch-1',
            projectId: 'p-1',
            sessionId: 's-1',
            terminalId: 't-1',
            provider: 'codex',
            name: 'Codex',
            permissionClass: 'standard',
            messaging: {
                deliveryMode: 'unavailable',
                health: 'unsupported',
                reason: 'adapter_unavailable',
                checkedAt: 1,
                nextAction: 'restart_terminal',
            },
        });
        registry.activate({ ref: begin.ref, launchId: 'launch-1' });
        const agentContext = registry.authenticate({
            hostId: 'host-1',
            endpointId: begin.ref.endpointId,
            generation: begin.ref.generation,
            token: begin.token,
        });
        expect(agentContext.capabilities).toContain('agents.render');
        const internal = agentCommandRequest(
            {
                method: 'agent.htmlRender.create',
                params: { html: VALID_HTML, title: 'Allowed' },
            },
            agentContext,
            'req-2',
            registry,
        );
        expect(internal.method).toBe('agent.htmlRender.createInternal');
    });

    it('deletes unreferenced blob rows and orphan files during GC', () => {
        const f = setup();
        const published = publishChatHtmlRender(
            { database: f.database, logger: f.logger, states: f.states as never, store: f.store },
            { caller: f.caller, html: VALID_HTML, title: 'Temp' },
        );
        const orphanId = 'htmlr-ffffffffffffffffffffffff';
        f.store.writeBlob(orphanId, VALID_HTML);
        f.database.deleteSession(f.session.id);
        const result = runHtmlRenderGarbageCollection(f.database, f.store);
        expect(result.removedRows).toBe(1);
        expect(result.removedFiles).toBe(1);
        expect(f.store.readBlob(published.renderId)).toBeUndefined();
        expect(f.store.readBlob(orphanId)).toBeUndefined();
    });
});

describe('HTML render replay stamping, fork, rewind, and session rebinding', () => {
    it('matches command outputs on replay, falls back to turnIdHint, and preserves reference identity', () => {
        const renderA = 'htmlr-111111111111111111111111';
        const renderB = 'htmlr-222222222222222222222222';
        const mounts = [
            {
                terminalId: 't-1',
                conversationKey: 's-1',
                renderId: renderA,
                turnIdHint: 'live-turn-1',
                sequence: 1,
                title: 'Card A',
                height: 240,
                sourcePath: null,
                requestKey: null,
                createdAt: 10,
            },
            {
                terminalId: 't-1',
                conversationKey: 's-1',
                renderId: renderB,
                turnIdHint: 'history:2',
                sequence: 2,
                title: 'Card B',
                height: null,
                sourcePath: null,
                requestKey: null,
                createdAt: 20,
            },
        ];
        const turns: AgentChatTurn[] = [
            { id: 'history:1', status: 'completed' },
            { id: 'history:2', status: 'completed' },
        ];
        const items: AgentChatItem[] = [
            {
                id: 'cmd-1',
                type: 'command',
                turnId: 'history:1',
                command: 'caxri html render report.html',
                output: `...truncated {"renderId":"${renderA}"}`,
                status: 'completed',
            },
        ];
        const stamped = stampHtmlRendersOnTurns(turns, items, mounts);
        expect(stamped[0].htmlRenders).toEqual([
            { renderId: renderA, title: 'Card A', height: 240 },
        ]);
        expect(stamped[1].htmlRenders).toEqual([{ renderId: renderB, title: 'Card B' }]);
        // Re-stamping unchanged turns must return the exact same array reference.
        expect(stampHtmlRendersOnTurns(stamped, items, mounts)).toBe(stamped);
        expect(stampHtmlRendersOnTurns(turns, items, [])).toBe(turns);
        const unchangedOperations = [{ op: 'state' as const, state: { turns: stamped } }];
        expect(stampHtmlRendersOnOperations(unchangedOperations, items, mounts)[0]).toBe(
            unchangedOperations[0],
        );
    });

    it('copies only pre-cut cards on fork and keeps blobs when the source Session is deleted', () => {
        const f = setup();
        f.database.rebindAgentSession(f.terminal.id, 'codex', 'agent-src');
        const first = publishChatHtmlRender(
            { database: f.database, logger: f.logger, states: f.states as never, store: f.store },
            { caller: f.caller, html: VALID_HTML, title: 'Turn 1 Card' },
        );
        f.states.activeTurnId = 'turn-2';
        f.states.turns = [
            {
                id: 'turn-1',
                status: 'completed',
                htmlRenders: [{ renderId: first.renderId, title: 'Turn 1 Card' }],
            },
            { id: 'turn-2', status: 'completed' },
        ];
        const second = publishChatHtmlRender(
            { database: f.database, logger: f.logger, states: f.states as never, store: f.store },
            { caller: f.caller, html: VALID_HTML, title: 'Turn 2 Card' },
        );
        const cut = computeForkHtmlRenderCut(
            {
                items: [],
                turns: [
                    {
                        id: 'turn-1',
                        status: 'completed',
                        htmlRenders: [{ renderId: first.renderId, title: 'Turn 1 Card' }],
                    },
                    {
                        id: 'turn-2',
                        status: 'completed',
                        htmlRenders: [{ renderId: second.renderId, title: 'Turn 2 Card' }],
                    },
                ],
                truncated: false,
            },
            1,
            false,
        );
        const { session: forkSession } = f.database.createSession(f.project.id, null);
        const forkTerminal = f.database.createTerminal(
            forkSession.id,
            'codex',
            f.projectRoot,
            'chat',
        );
        f.database.rebindAgentSession(forkTerminal.id, 'codex', 'agent-fork');
        expect(
            copyHtmlRendersForFork(f.database, f.terminal.id, forkTerminal.id, 'agent-fork', cut),
        ).toBe(1);

        f.database.deleteSession(f.session.id);
        expect(runHtmlRenderGarbageCollection(f.database, f.store).removedRows).toBe(1);
        expect(
            readChatHtmlRender(
                { database: f.database, store: f.store },
                { terminalId: forkTerminal.id, renderId: first.renderId },
            ).html,
        ).toBe(VALID_HTML);
        expect(() =>
            readChatHtmlRender(
                { database: f.database, store: f.store },
                { terminalId: forkTerminal.id, renderId: second.renderId },
            ),
        ).toThrow(CaxriError);
    });

    it('supports rewind version linking, refusal rollback, commit pruning, and switchTo rebind', () => {
        const f = setup();
        f.database.rebindAgentSession(f.terminal.id, 'codex', 'claude-1');
        const card = publishChatHtmlRender(
            { database: f.database, logger: f.logger, states: f.states as never, store: f.store },
            { caller: f.caller, html: VALID_HTML, title: 'Rewind Card' },
        );
        const versions = chatStateStore(f.database).versions;
        versions.save({
            terminalId: f.terminal.id,
            id: 'ver-refused',
            agentSessionId: 'claude-1',
            anchorTurnId: null,
            items: [],
            turns: [{ id: 'turn-1', status: 'completed' }],
        });
        const linked = linkHtmlRendersForRewindVersion(
            f.database,
            f.terminal.id,
            'ver-refused',
            [
                {
                    id: 'turn-1',
                    status: 'completed',
                    htmlRenders: [{ renderId: card.renderId, title: 'Rewind Card' }],
                },
            ],
            [],
        );
        expect(linked).toEqual([card.renderId]);
        // Refused rewind deletes the version; live mount stays untouched.
        versions.remove(f.terminal.id, 'ver-refused');
        expect(
            readChatHtmlRender(
                { database: f.database, store: f.store },
                { terminalId: f.terminal.id, renderId: card.renderId },
            ).renderId,
        ).toBe(card.renderId);

        // Committed rewind moves access to the kept version and removes the live mount.
        versions.save({
            terminalId: f.terminal.id,
            id: 'ver-kept',
            agentSessionId: 'claude-1',
            anchorTurnId: null,
            items: [],
            turns: [{ id: 'turn-1', status: 'completed' }],
        });
        linkHtmlRendersForRewindVersion(
            f.database,
            f.terminal.id,
            'ver-kept',
            [
                {
                    id: 'turn-1',
                    status: 'completed',
                    htmlRenders: [{ renderId: card.renderId, title: 'Rewind Card' }],
                },
            ],
            [],
        );
        commitHtmlRendersRewind(f.database, f.terminal.id, 'claude-1', [card.renderId]);
        expect(() =>
            readChatHtmlRender(
                { database: f.database, store: f.store },
                { terminalId: f.terminal.id, renderId: card.renderId },
            ),
        ).toThrow(CaxriError);
        expect(
            readChatHtmlRender(
                { database: f.database, store: f.store },
                { terminalId: f.terminal.id, renderId: card.renderId, versionId: 'ver-kept' },
            ).html,
        ).toBe(VALID_HTML);

        // Rebinding conversation key preserves mounts across switchTo and Terminal <-> Chat switches.
        const secondCard = publishChatHtmlRender(
            { database: f.database, logger: f.logger, states: f.states as never, store: f.store },
            { caller: f.caller, html: VALID_HTML, title: 'Switch Card' },
        );
        rebindHtmlRenderConversation(f.database, f.terminal.id, 'claude-1', 'claude-2');
        f.database.rebindAgentSession(f.terminal.id, 'codex', 'claude-2');
        expect(
            readChatHtmlRender(
                { database: f.database, store: f.store },
                { terminalId: f.terminal.id, renderId: secondCard.renderId },
            ).title,
        ).toBe('Switch Card');
    });
});

describe('mobile HTML render chunking', () => {
    it('chunks large payloads with matching SHA-256 and returns null on NOT_FOUND', async () => {
        const html = `<!doctype html><html><body>${'x'.repeat(MOBILE_HTML_RENDER_CHUNK_LENGTH)}</body></html>`;
        const byteSize = Buffer.byteLength(html, 'utf8');
        const expectedSha = createHash('sha256').update(html, 'utf8').digest('hex');
        const request = vi
            .fn()
            .mockImplementation((_method: string, parameters: { renderId: string }) => {
                if (parameters.renderId === 'htmlr-000000000000000000000000') {
                    return Promise.reject(new CaxriError('NOT_FOUND', 'missing'));
                }
                return Promise.resolve({
                    renderId: parameters.renderId,
                    title: 'Large Card',
                    html,
                    byteSize,
                    createdAt: 1,
                });
            });
        const domain = { request } as unknown as ServerDomainService;

        expect(
            await readMobileAgentChatHtmlRenderChunk(domain, {
                terminalId: 't-1',
                renderId: 'htmlr-000000000000000000000000',
                chunkIndex: 0,
            }),
        ).toBeNull();

        const chunk0 = await readMobileAgentChatHtmlRenderChunk(domain, {
            terminalId: 't-1',
            renderId: 'htmlr-aaaaaaaaaaaaaaaaaaaaaaaa',
            chunkIndex: 0,
        });
        const chunk1 = await readMobileAgentChatHtmlRenderChunk(domain, {
            terminalId: 't-1',
            renderId: 'htmlr-aaaaaaaaaaaaaaaaaaaaaaaa',
            chunkIndex: 1,
        });
        expect(chunk0?.chunkCount).toBe(2);
        expect(chunk0?.sha256).toBe(expectedSha);
        const reassembled = Buffer.from(`${chunk0!.data}${chunk1!.data}`, 'base64').toString(
            'utf8',
        );
        expect(reassembled).toBe(html);
        // Second chunk reuses the cached domain response.
        expect(request).toHaveBeenCalledTimes(2);
    });
});
