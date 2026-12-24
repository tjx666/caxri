import type { SessionSignals } from '@caxri/protocol';
import type { Rectangle } from 'electron';

import type { BrowserAuthHudCard } from '../../shared/browser-auth-hud';
import { BROWSER_AUTH_HUD_LAYOUT } from '../../shared/browser-auth-hud';

/**
 * Maximum time a card stays floating while its requester process is still alive (the sidebar keeps it longer).
 */
export const HUD_ALIVE_MAX_MS = 120_000;
/**
 * How long a card stays floating after a short-lived requester (for example an approval page opener) has exited.
 */
export const HUD_EXITED_HOLD_MS = 20_000;

/**
 * Computes the transparent panel bounds centered horizontally near the top of `workArea`, with outer padding reserved
 * for CSS drop shadows so the first card's top border rests exactly `topOffset` pixels below the menu bar.
 */
export function computeBrowserAuthHudBounds(workArea: Rectangle, cardCount: number): Rectangle {
    const visibleCount = Math.max(
        1,
        Math.min(Math.trunc(cardCount) || 1, BROWSER_AUTH_HUD_LAYOUT.maxVisibleCards),
    );
    const width = BROWSER_AUTH_HUD_LAYOUT.cardWidth + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX * 2;
    const rawHeight =
        visibleCount * BROWSER_AUTH_HUD_LAYOUT.cardHeight +
        (visibleCount - 1) * BROWSER_AUTH_HUD_LAYOUT.cardGap +
        BROWSER_AUTH_HUD_LAYOUT.shadowPaddingTop +
        BROWSER_AUTH_HUD_LAYOUT.shadowPaddingBottom;
    const maxHeight = Math.max(
        BROWSER_AUTH_HUD_LAYOUT.cardHeight,
        workArea.height - BROWSER_AUTH_HUD_LAYOUT.topOffset,
    );
    const height = Math.min(rawHeight, maxHeight);
    return {
        x: Math.round(workArea.x + (workArea.width - width) / 2),
        y: Math.round(
            workArea.y +
                BROWSER_AUTH_HUD_LAYOUT.topOffset -
                BROWSER_AUTH_HUD_LAYOUT.shadowPaddingTop,
        ),
        width,
        height,
    };
}

/**
 * Selects the cards that should appear in the floating HUD right now, sorted oldest-first so existing cards do not jump
 * vertical slots when another concurrent request arrives.
 */
export function selectVisibleHudCards(
    signals: SessionSignals | undefined,
    options: {
        now: number;
        isSessionShown: (sessionId: string) => boolean;
        aliveMaxMs?: number;
        exitedHoldMs?: number;
    },
): { cards: BrowserAuthHudCard[]; nextExpiryMs?: number } {
    if (!signals) return { cards: [] };
    const aliveMaxMs = options.aliveMaxMs ?? HUD_ALIVE_MAX_MS;
    const exitedHoldMs = options.exitedHoldMs ?? HUD_EXITED_HOLD_MS;
    const candidates: Array<{ card: BrowserAuthHudCard; expiresAt: number }> = [];
    for (const [sessionId, signal] of Object.entries(signals.sessions)) {
        const auth = signal.browserAuth;
        if (!auth || options.isSessionShown(sessionId)) continue;
        const expiresAt = auth.since + (auth.isRequesterAlive ? aliveMaxMs : exitedHoldMs);
        if (options.now >= expiresAt) continue;
        candidates.push({
            expiresAt,
            card: {
                id: auth.id,
                sessionId,
                kind: auth.kind,
                host: auth.host,
                ...(auth.userCode && { userCode: auth.userCode }),
                command: auth.command,
                cwd: auth.cwd,
                sessionTitle: auth.sessionTitle,
                projectTitle: auth.projectTitle,
                ...(auth.provider && { provider: auth.provider }),
                since: auth.since,
            },
        });
    }
    candidates.sort(
        (left, right) =>
            left.card.since - right.card.since || left.card.id.localeCompare(right.card.id),
    );
    const visible = candidates.slice(0, BROWSER_AUTH_HUD_LAYOUT.maxVisibleCards);
    if (visible.length === 0) return { cards: [] };
    const nextExpiryAt = Math.min(...visible.map((item) => item.expiresAt));
    return {
        cards: visible.map((item) => item.card),
        nextExpiryMs: Math.max(0, nextExpiryAt - options.now),
    };
}
