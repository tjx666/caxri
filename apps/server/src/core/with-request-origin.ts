import type { CommandAdapter } from '@caxri/protocol';

import { runWithRequestOrigin } from '../domains/window-presence';

/**
 * `createWorkbenchSnapshots` builds `app.bootstrap` from SQLite models, already-validated `ConfigService` values, and
 * Zod-cached `sessionStates`. Re-parsing thousands of records synchronously inside Server Core blocked its event loop
 * for 157-682ms per call in production, while every wire client still validates replies in `ServerClient`.
 */
const SERVER_PREVALIDATED_METHODS = new Set(['app.bootstrap'] as const);

/**
 * Scopes each request to its connection so handlers that must tell connections apart (per-window presence) can read it
 * without the domain layer growing a connection parameter on every method.
 */
export function withRequestOrigin(adapter: CommandAdapter): CommandAdapter {
    return {
        ...(adapter.isAvailable && { isAvailable: () => adapter.isAvailable!() }),
        validatesResult: adapter.validatesResult ?? SERVER_PREVALIDATED_METHODS,
        invoke: (request, context, invocation) =>
            runWithRequestOrigin(context.connection?.connectionId, () =>
                adapter.invoke(request, context, invocation),
            ),
    };
}
