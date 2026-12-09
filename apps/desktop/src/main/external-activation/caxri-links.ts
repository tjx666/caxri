import type { ServerEvent } from '@caxri/protocol';
import { logEventCatalog, parseCaxriLink } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { errorLogFields } from '@caxri/system';

import type { SessionActivationOptions } from './session-activation';
import { activateSession } from './session-activation';

export interface CaxriLinkOptions extends SessionActivationOptions {
    logger: Pick<StructuredLogger, 'write'>;
    now?: () => number;
    sendEvent: (event: ServerEvent) => void;
}

/**
 * Opens one `caxri://` link macOS handed to Caxri. Every link raises the Workbench, so a click never looks ignored; a
 * Session link then selects its Session, or tells the user why it could not. A link this build does not understand only
 * focuses Caxri and is logged with its closed rejection, never with the URL.
 */
export async function openCaxriLink(options: CaxriLinkOptions, url: string): Promise<void> {
    const now = options.now ?? Date.now;
    const startedAt = now();
    const parsed = parseCaxriLink(url);
    const log = (level: 'info' | 'warn', outcome: string, fields: Record<string, unknown> = {}) =>
        options.logger.write(level, logEventCatalog.desktop.linkOpened, {
            fields: { outcome, durationMs: now() - startedAt, ...fields },
        });
    if (!parsed.ok) {
        log('warn', parsed.reason);
        try {
            await options.focusMainWindow();
        } catch (error) {
            log('warn', 'failed', errorLogFields(error));
        }
        return;
    }
    const { sessionId } = parsed.target;
    try {
        const outcome = await activateSession(options, sessionId);
        if (outcome !== 'selected')
            options.sendEvent({
                event: 'desktop.sessionLinkUnavailable',
                payload: { reason: outcome },
            });
        log('info', outcome, { sessionId });
    } catch (error) {
        log('warn', 'failed', { sessionId, ...errorLogFields(error) });
    }
}
