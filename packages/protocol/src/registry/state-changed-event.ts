import { z } from 'zod';

import { identifierSchema } from '../domain/identifiers.js';
import { windowKeySchema } from '../domain/window-presence-contract.js';

const fullStateChangeReasonSchema = z.enum([
    'project.create',
    'project.delete',
    'project.import',
    'project.hide',
    'project.reorder',
    'project.repositoryKeys',
    'project.runningOrder',
    'project.setIcon',
    'project.setChatDefault',
    'session.create',
    'session.select',
    'session.archive',
    'session.reorder',
    'session.reorderPinned',
    'session.setPinned',
    'session.unarchive',
    'session.detach',
    'session.resume',
    'session.delete',
    'session.workbenchRoot',
    'terminal.create',
    'terminal.close',
    'terminal.moveToNewSession',
    'unknown',
    'window.openSessions',
]);

/**
 * Why the whole workbench view has to be re-read. Exported because handlers that announce one are spread across several
 * modules, and the Renderer's command convergence matches on the exact string.
 */
export type FullStateChangeReason = z.infer<typeof fullStateChangeReasonSchema>;

const stateChangeRecordIdsSchema = z.array(identifierSchema).max(64).default([]);
const windowOpenSessionIdsSchema = z.array(identifierSchema).max(64);
const windowOpenSessionsSchema = z.record(windowKeySchema, windowOpenSessionIdsSchema).optional();

const stateChangedShapeSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('full'), reason: fullStateChangeReasonSchema }),
    z.object({
        kind: z.literal('records'),
        sessionIds: stateChangeRecordIdsSchema,
        terminalIds: stateChangeRecordIdsSchema,
    }),
    z.object({
        kind: z.literal('selection'),
        sessionId: identifierSchema,
        projectId: identifierSchema,
        windowKey: windowKeySchema.optional(),
        windowOpenSessions: windowOpenSessionsSchema,
        lastVisitedAt: z.number().int().nonnegative(),
    }),
]);

const STATE_CHANGED_KINDS: ReadonlySet<unknown> = new Set(['full', 'records', 'selection']);

function normalizeStateChangedPayload(value: unknown): unknown {
    if (
        typeof value === 'object' &&
        value !== null &&
        'kind' in value &&
        STATE_CHANGED_KINDS.has(value.kind)
    ) {
        return value;
    }
    /**
     * Future event scopes must converge safely until this client knows how to patch them.
     */
    return { kind: 'full', reason: 'unknown' };
}

export const stateChangedPayloadSchema = z.preprocess(
    normalizeStateChangedPayload,
    stateChangedShapeSchema,
);
