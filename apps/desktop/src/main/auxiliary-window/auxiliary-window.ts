import process from 'node:process';

import type { LogEventName } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import type { BrowserWindowConstructorOptions, Rectangle } from 'electron';
import { BrowserWindow, Notification } from 'electron';

import { isBenignRendererErrorMessage } from '../../shared/renderer-error-policy';
import { consoleErrorLogFields } from '../console-error-fields';
import { decideCrashRecovery } from '../crash-policy';
import { translateMain } from '../locale';
import { observeRendererHangs } from '../renderer-hang-observer';

/**
 * Log events one auxiliary window writes for its own Renderer lifecycle. Each window keeps a distinct catalog group so
 * a crash loop in an optional window is never mistaken for the Workbench's.
 */
interface AuxiliaryWindowLogEvents {
    consoleError: LogEventName;
    preloadError: LogEventName;
    renderProcessCrashLoop: LogEventName;
    renderProcessGone: LogEventName;
    responsive: LogEventName;
    unresponsive: LogEventName;
}

export interface AuxiliaryWindowOptions {
    browserWindow: BrowserWindowConstructorOptions;
    events: AuxiliaryWindowLogEvents;
    /**
     * Suppresses crash-recovery reloads and error logs once app quit has been accepted.
     */
    isQuitting?: () => boolean;
    logger: Pick<StructuredLogger, 'write'>;
    /**
     * Optional hook called when the Renderer enters a crash loop right before the failed window is destroyed, so
     * callers can surface a notice instead of silently vanishing.
     */
    onCrashLoop?: () => void;
    /**
     * Immutable entry URL; navigation to anything else is refused and crash recovery reloads exactly this URL.
     */
    rendererUrl: string;
    showOnReady: boolean;
}

/**
 * Creates one optional, single-purpose Electron window (Process Explorer, Caxri Bot) with the shared hardening every
 * auxiliary window needs: denied `window.open`, navigation pinned to the immutable entry URL, console and preload error
 * logging, hang observation, and bounded crash recovery that destroys only the failed window after a crash loop.
 *
 * The caller owns single-instance focus and its own IPC; this helper owns only the window's Renderer lifecycle.
 */
export function createAuxiliaryWindow(options: AuxiliaryWindowOptions): BrowserWindow {
    const { events, logger, rendererUrl } = options;
    const window = new BrowserWindow({ ...options.browserWindow, show: false });
    let crashTimestampsMs: number[] = [];
    window.once('ready-to-show', () => {
        if (options.showOnReady) window.show();
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
        /**
         * A crashed WebContents may no longer report its current URL. Compare against the immutable entry URL so
         * recovery is allowed without widening navigation privileges.
         */
        if (url === rendererUrl) return;
        event.preventDefault();
    });
    window.webContents.on('console-message', (details) => {
        if (details.level !== 'error' || isBenignRendererErrorMessage(details.message)) return;
        logger.write('error', events.consoleError, { fields: consoleErrorLogFields(details) });
    });
    window.webContents.on('preload-error', () => {
        logger.write('error', events.preloadError, { fields: { code: 'PRELOAD_ERROR' } });
    });
    observeRendererHangs(
        window.webContents,
        events,
        () => logger,
        () => !window.isDestroyed(),
    );
    window.webContents.on('render-process-gone', (_event, details) => {
        if (details.reason === 'clean-exit' || options.isQuitting?.() || window.isDestroyed())
            return;
        const recovery = decideCrashRecovery(crashTimestampsMs, Date.now());
        crashTimestampsMs = recovery.crashTimestampsMs;
        const { decision } = recovery;
        if (decision.action === 'reload') {
            logger.write('warn', events.renderProcessGone, {
                fields: {
                    code: 'RENDER_PROCESS_GONE',
                    reason: details.reason,
                    crashCount: decision.crashCount,
                    delayMs: decision.delayMs ?? 0,
                },
            });
            setTimeout(() => {
                if (!options.isQuitting?.() && !window.isDestroyed())
                    // `render-process-gone` recovery reload is best-effort: a failed reload here re-triggers this same
                    // crash-recovery handler on the next crash event, so it is deliberately fire-and-forget.
                    // eslint-disable-next-line unicorn/prefer-await -- see comment above
                    window.loadURL(rendererUrl).catch(() => {});
            }, decision.delayMs);
            return;
        }
        logger.write('error', events.renderProcessCrashLoop, {
            fields: {
                code: 'RENDER_PROCESS_CRASH_LOOP',
                reason: details.reason,
                crashCount: decision.crashCount,
            },
        });
        /**
         * An auxiliary window is optional, so stop only its failed window. Creating the next window starts a fresh
         * crash history and leaves the healthy Workbench untouched.
         */
        try {
            options.onCrashLoop?.();
        } finally {
            window.destroy();
        }
    });
    // The window is created synchronously and returned before navigation settles; load failures surface through the
    // 'render-process-gone'/'preload-error' handlers above, so this is deliberately fire-and-forget.
    // eslint-disable-next-line unicorn/prefer-await -- see comment above
    window.loadURL(rendererUrl).catch(() => {});
    return window;
}

/**
 * Wires an auxiliary window's `moved`/`resized`/`close` events to remember its normal bounds. Shared by the Agent Caxri
 * Bot and Process Explorer controllers so this wiring, and the display-clamped restore it feeds (`bounds.ts`), exist in
 * exactly one place instead of two near-identical copies. `close` also covers a crash-like destroy that never reaches
 * `moved`/`resized` again.
 */
export function trackAuxiliaryWindowBounds(
    window: BrowserWindow,
    remember: (bounds: Rectangle) => void,
): void {
    const onChange = (): void => {
        if (!window.isDestroyed()) remember(window.getNormalBounds());
    };
    window.on('moved', onChange);
    window.on('resized', onChange);
    window.on('close', onChange);
}

/**
 * Restores and, in a visible launch, raises an existing auxiliary window. Returns false when the caller must create a
 * new one.
 */
export function isAuxiliaryWindowRevealed(
    window: BrowserWindow | undefined,
    isVisibleMode: boolean,
): window is BrowserWindow {
    if (!window || window.isDestroyed()) return false;
    if (window.isMinimized()) window.restore();
    if (isVisibleMode) {
        window.show();
        window.focus();
    }
    return true;
}

/**
 * Surfaces a non-blocking OS notice when an auxiliary window stops after repeated Renderer crashes so it does not
 * vanish without explanation. Suppressed in hidden/E2E launches and when OS notifications are unsupported.
 */
export function notifyAuxiliaryWindowCrashLoop(windowTitle: string, isVisibleMode: boolean): void {
    if (!isVisibleMode || process.env.CAXRI_E2E === '1') return;
    try {
        if (!Notification.isSupported()) return;
        new Notification({
            title: translateMain('desktop.window.crashLoopTitle', { window: windowTitle }),
            body: translateMain('desktop.window.crashLoopBody'),
        }).show();
    } catch {
        // Unit tests that mock `electron` without `Notification` throw on the missing mock export.
    }
}
