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
 * Outer margin around the rendered card stack where cursor proximity fades the click-through HUD.
 */
export const HUD_CURSOR_PROXIMITY_PX = 12;

/**
 * Returns how many fixed-height cards fit inside `workArea` without clipping, clamped to `[1, maxVisibleCards]`.
 */
export function maxVisibleHudCardsForWorkArea(workArea: Rectangle): number {
    const availableHeight =
        workArea.height -
        BROWSER_AUTH_HUD_LAYOUT.shadowPaddingTop -
        BROWSER_AUTH_HUD_LAYOUT.shadowPaddingBottom;
    const fittingCount = Math.floor(
        (availableHeight + BROWSER_AUTH_HUD_LAYOUT.cardGap) /
            (BROWSER_AUTH_HUD_LAYOUT.cardHeight + BROWSER_AUTH_HUD_LAYOUT.cardGap),
    );
    return Math.max(1, Math.min(fittingCount, BROWSER_AUTH_HUD_LAYOUT.maxVisibleCards));
}

function isActionableHudCard(card: BrowserAuthHudCard): boolean {
    return card.kind === 'login' || card.kind === 'approval' || Boolean(card.userCode);
}

/**
 * Computes the transparent panel bounds anchored at the bottom-right of `workArea`, with outer padding reserved for CSS
 * drop shadows so shadows stay unclipped and additional cards grow upward without shifting the bottom card.
 */
export function computeBrowserAuthHudBounds(workArea: Rectangle, cardCount: number): Rectangle {
    const visibleCount = Math.max(
        1,
        Math.min(Math.trunc(cardCount) || 1, maxVisibleHudCardsForWorkArea(workArea)),
    );
    const fullWidth =
        BROWSER_AUTH_HUD_LAYOUT.cardWidth + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX * 2;
    const width = Math.min(fullWidth, Math.max(0, workArea.width));
    const rawHeight =
        visibleCount * BROWSER_AUTH_HUD_LAYOUT.cardHeight +
        (visibleCount - 1) * BROWSER_AUTH_HUD_LAYOUT.cardGap +
        BROWSER_AUTH_HUD_LAYOUT.shadowPaddingTop +
        BROWSER_AUTH_HUD_LAYOUT.shadowPaddingBottom;
    const maxHeight = Math.max(BROWSER_AUTH_HUD_LAYOUT.cardHeight, workArea.height);
    const height = Math.min(rawHeight, maxHeight);
    return {
        x: Math.max(
            workArea.x,
            Math.min(
                workArea.x + workArea.width - width,
                Math.round(
                    workArea.x +
                        workArea.width -
                        BROWSER_AUTH_HUD_LAYOUT.rightOffset -
                        BROWSER_AUTH_HUD_LAYOUT.cardWidth -
                        BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX,
                ),
            ),
        ),
        y: Math.max(
            workArea.y,
            Math.round(
                workArea.y +
                    workArea.height -
                    BROWSER_AUTH_HUD_LAYOUT.bottomOffset +
                    BROWSER_AUTH_HUD_LAYOUT.shadowPaddingBottom -
                    height,
            ),
        ),
        width,
        height,
    };
}

/**
 * Returns true when `cursor` lies inside the rendered card stack rectangle (excluding transparent shadow gutters)
 * expanded by `proximityPx`.
 */
export function isCursorNearHudCards(
    cursor: { x: number; y: number },
    windowBounds: Rectangle,
    proximityPx = HUD_CURSOR_PROXIMITY_PX,
): boolean {
    const left = windowBounds.x + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX - proximityPx;
    const right =
        windowBounds.x + windowBounds.width - BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX + proximityPx;
    const top = windowBounds.y + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingTop - proximityPx;
    const bottom =
        windowBounds.y +
        windowBounds.height -
        BROWSER_AUTH_HUD_LAYOUT.shadowPaddingBottom +
        proximityPx;
    return cursor.x >= left && cursor.x <= right && cursor.y >= top && cursor.y <= bottom;
}

/**
 * Selects the cards that should appear in the floating HUD right now, sorted oldest-first so existing cards stay
 * anchored at the bottom-right slot when another concurrent request arrives.
 */
export function selectVisibleHudCards(
    signals: SessionSignals | undefined,
    options: {
        now: number;
        isAppFocused?: () => boolean;
        isSessionShown: (sessionId: string) => boolean;
        aliveMaxMs?: number;
        exitedHoldMs?: number;
        maxVisibleCards?: number;
    },
): { cards: BrowserAuthHudCard[]; nextExpiryMs?: number } {
    if (!signals || options.isAppFocused?.()) return { cards: [] };
    const aliveMaxMs = options.aliveMaxMs ?? HUD_ALIVE_MAX_MS;
    const exitedHoldMs = options.exitedHoldMs ?? HUD_EXITED_HOLD_MS;
    const limit = Math.max(
        1,
        Math.min(
            Math.trunc(options.maxVisibleCards ?? BROWSER_AUTH_HUD_LAYOUT.maxVisibleCards) || 1,
            BROWSER_AUTH_HUD_LAYOUT.maxVisibleCards,
        ),
    );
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
    const visible =
        candidates.length > limit
            ? candidates
                  .toSorted(
                      (left, right) =>
                          Number(isActionableHudCard(right.card)) -
                              Number(isActionableHudCard(left.card)) ||
                          right.card.since - left.card.since ||
                          right.card.id.localeCompare(left.card.id),
                  )
                  .slice(0, limit)
            : candidates;
    visible.sort(
        (left, right) =>
            left.card.since - right.card.since || left.card.id.localeCompare(right.card.id),
    );
    if (visible.length === 0) return { cards: [] };
    const nextExpiryAt = Math.min(...visible.map((item) => item.expiresAt));
    return {
        cards: visible.map((item) => item.card),
        nextExpiryMs: Math.max(0, nextExpiryAt - options.now),
    };
}
