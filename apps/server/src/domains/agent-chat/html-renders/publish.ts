import { createHash, randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

import type { HtmlRenderCreateResult, ServerOperationParameters } from '@caxri/protocol';
import {
    CaxriError,
    MAX_HTML_RENDER_PROFILE_BYTES,
    validateHtmlRenderDocument,
} from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';

import type { CaxriDatabase } from '../../db';
import { htmlRenderConversationKey } from '../../db';
import { requireChatTerminal } from '../chat-launch';
import { chatStateStore } from '../chat-state-store';
import type { ChatStates } from '../chat-states';
import { runHtmlRenderGarbageCollection } from './lifecycle';
import type { HtmlRenderBlobStore } from './store';

function isWithinRoot(rootPath: string, candidatePath: string): boolean {
    const resolvedRoot = resolve(rootPath);
    const resolvedCandidate = resolve(candidatePath);
    const relativePath = relative(resolvedRoot, resolvedCandidate);
    return (
        relativePath !== '' &&
        relativePath !== '..' &&
        !relativePath.startsWith('../') &&
        !isAbsolute(relativePath)
    );
}

function authorizedSourcePath(projectRoot: string, sourcePath: string | undefined): string | null {
    if (!sourcePath) return null;
    try {
        // oxlint-disable-next-line node/no-sync -- canonicalizes Project root on the synchronous publish path.
        const realRoot = realpathSync(projectRoot);
        // oxlint-disable-next-line node/no-sync -- canonicalizes sourcePath on the synchronous publish path.
        const realCandidate = realpathSync(sourcePath);
        return isWithinRoot(realRoot, realCandidate) ? sourcePath : null;
    } catch {
        return isWithinRoot(projectRoot, sourcePath) ? sourcePath : null;
    }
}

export interface PublishHtmlRenderDependencies {
    database: CaxriDatabase;
    logger: StructuredLogger;
    states: Pick<ChatStates, 'get'>;
    store: HtmlRenderBlobStore;
    now?: () => number;
}

/**
 * Validates and persists a self-contained HTML snapshot for the calling Agent Chat turn, enforcing profile storage
 * budgets, idempotent `requestId` handling, and Project-root scoping for `sourcePath`.
 */
export function publishChatHtmlRender(
    dependencies: PublishHtmlRenderDependencies,
    parameters: ServerOperationParameters<'agent.htmlRender.createInternal'>,
): HtmlRenderCreateResult {
    const { caller, html, title, height, sourcePath, requestId } = parameters;
    const { database, logger, states, store } = dependencies;
    const now = dependencies.now?.() ?? Date.now();
    const model = chatStateStore(database).htmlRenders;
    const logPublish = (
        outcome: 'published' | 'reused' | 'rejected',
        reason: string | null,
        byteSize: number | null,
        hasSourcePath: boolean,
    ): void => {
        logger.write(
            outcome === 'rejected' ? 'warn' : 'info',
            logEventCatalog.agentChat.htmlRenderPublished,
            {
                fields: {
                    terminalId: caller.terminalId,
                    outcome,
                    reason,
                    byteSize,
                    hasSourcePath,
                },
            },
        );
    };

    const terminal = requireChatTerminal(database, caller.terminalId);
    if (terminal.sessionId !== caller.sessionId) {
        logPublish('rejected', 'caller_mismatch', null, false);
        throw new CaxriError('FORBIDDEN', 'Agent Endpoint does not match the target Session');
    }
    const project = database.getProject(caller.projectId);
    if (!project || database.getSession(caller.sessionId)?.projectId !== caller.projectId) {
        logPublish('rejected', 'project_mismatch', null, false);
        throw new CaxriError('FORBIDDEN', 'Agent Endpoint does not match the target Project');
    }

    const conversationKey = htmlRenderConversationKey(terminal.id, terminal.agentSessionId);
    const requestKey = requestId ?? null;
    if (requestKey !== null) {
        const existing = model.findByRequestKey(terminal.id, conversationKey, requestKey);
        if (existing) {
            logPublish('reused', null, null, existing.sourcePath !== null);
            return { renderId: existing.renderId };
        }
    }

    const validation = validateHtmlRenderDocument(html);
    if (!validation.ok) {
        logPublish('rejected', validation.reason, null, false);
        throw new CaxriError('VALIDATION', validation.detail);
    }

    let totalBytes = model.totalBlobBytes();
    if (totalBytes + validation.byteSize > MAX_HTML_RENDER_PROFILE_BYTES) {
        runHtmlRenderGarbageCollection(database, store);
        totalBytes = model.totalBlobBytes();
        if (totalBytes + validation.byteSize > MAX_HTML_RENDER_PROFILE_BYTES) {
            logPublish('rejected', 'profile_quota', validation.byteSize, false);
            throw new CaxriError(
                'CAPACITY',
                'HTML render storage limit reached for this profile; delete old Sessions to free space',
            );
        }
    }

    const digest = createHash('sha256').update(html, 'utf8').digest('hex');
    const renderId = `htmlr-${randomBytes(12).toString('hex')}`;
    const keptSourcePath = authorizedSourcePath(project.rootPath, sourcePath);
    const state = states.get(terminal.id);
    const activeTurnId = state?.projection.snapshot.activeTurnId ?? null;

    store.writeBlob(renderId, html);
    let saved: ReturnType<typeof model.savePublished>;
    try {
        saved = model.savePublished({
            renderId,
            digest,
            byteSize: validation.byteSize,
            terminalId: terminal.id,
            conversationKey,
            turnIdHint: activeTurnId,
            title,
            height: height ?? null,
            sourcePath: keptSourcePath,
            requestKey,
            createdAt: now,
        });
    } catch (error) {
        store.deleteBlob(renderId);
        throw error;
    }
    if (saved.reused) {
        store.deleteBlob(renderId);
        logPublish('reused', null, validation.byteSize, saved.row.sourcePath !== null);
        return { renderId: saved.row.renderId };
    }

    if (state && activeTurnId !== null) {
        const currentTurns = state.projection.snapshot.turns;
        state.projection.apply([{ op: 'state', state: { turns: currentTurns } }]);
        state.projection.flush();
    }

    logPublish('published', null, validation.byteSize, keptSourcePath !== null);
    return { renderId: saved.row.renderId };
}
