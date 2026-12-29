import type { SessionSignals } from '@caxri/protocol';
import type { Rectangle } from 'electron';

import type { BrowserAuthHudCard } from '../../shared/browser-auth-hud';
import { BROWSER_AUTH_HUD_LAYOUT } from '../../shared/browser-auth-hud';

/**
 * Maximum time a blocking card (`login`, `approval`, or code-bearing open) stays floating while its requester process
 * is still alive (the sidebar keeps it longer).
 */
export const HUD_ALIVE_MAX_MS = 120_000;
/**
 * Shorter alive TTL for plain informational `open` cards without a verification code, which do not block the user.
 */
export const HUD_OPEN_ALIVE_MAX_MS = 20_000;
/**
 * How long a card stays floating after a short-lived requester (for example an approval page opener) has exited.
 */
export const HUD_EXITED_HOLD_MS = 20_000;
/**
 * Outer margin around the rendered card stack where cursor proximity fades the click-through HUD.
 */
export const HUD_CURSOR_PROXIMITY_PX = 12;
/**
 * Height of the compact overflow pill rendered at the top of the stack when additional eligible cards are hidden.
 */
export const HUD_OVERFLOW_PILL_HEIGHT = 24;

/**
 * Returns how many fixed-height cards fit inside `workArea` without clipping, clamped to `[1, maxVisibleCards]`.
 */
export function maxVisibleHudCardsForWorkArea(
    workArea: Rectangle,
    hasOverflowPill = false,
): number {
    const overflowReserve = hasOverflowPill
        ? HUD_OVERFLOW_PILL_HEIGHT + BROWSER_AUTH_HUD_LAYOUT.cardGap
        : 0;
    const availableHeight =
        workArea.height -
        BROWSER_AUTH_HUD_LAYOUT.shadowPaddingTop -
        BROWSER_AUTH_HUD_LAYOUT.shadowPaddingBottom -
        overflowReserve;
    const fittingCount = Math.floor(
        (availableHeight + BROWSER_AUTH_HUD_LAYOUT.cardGap) /
            (BROWSER_AUTH_HUD_LAYOUT.cardHeight + BROWSER_AUTH_HUD_LAYOUT.cardGap),
    );
    return Math.max(1, Math.min(fittingCount, BROWSER_AUTH_HUD_LAYOUT.maxVisibleCards));
}

function hudCardPriority(card: BrowserAuthHudCard): number {
    if (card.kind === 'keychain') return 2;
    if (card.kind === 'login' || card.kind === 'approval' || Boolean(card.userCode)) return 1;
    return 0;
}

/**
 * Computes the transparent panel bounds anchored at the bottom-left of `workArea`, with outer padding reserved for CSS
 * drop shadows so shadows stay unclipped and additional cards grow upward without shifting the bottom card.
 */
export function computeBrowserAuthHudBounds(
    workArea: Rectangle,
    cardCount: number,
    hasOverflowPill = false,
): Rectangle {
    const visibleCount = Math.max(
        1,
        Math.min(
            Math.trunc(cardCount) || 1,
            maxVisibleHudCardsForWorkArea(workArea, hasOverflowPill),
        ),
    );
    const fullWidth =
        BROWSER_AUTH_HUD_LAYOUT.cardWidth + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX * 2;
    const width = Math.min(fullWidth, Math.max(0, workArea.width));
    const overflowHeight = hasOverflowPill
        ? HUD_OVERFLOW_PILL_HEIGHT + BROWSER_AUTH_HUD_LAYOUT.cardGap
        : 0;
    const rawHeight =
        visibleCount * BROWSER_AUTH_HUD_LAYOUT.cardHeight +
        (visibleCount - 1) * BROWSER_AUTH_HUD_LAYOUT.cardGap +
        overflowHeight +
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
                        BROWSER_AUTH_HUD_LAYOUT.leftOffset -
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
 * anchored at the bottom-left slot when another concurrent request arrives.
 */
export function selectVisibleHudCards(
    signals: SessionSignals | undefined,
    options: {
        now: number;
        isAppFocused?: () => boolean;
        isSessionShown: (sessionId: string) => boolean;
        aliveMaxMs?: number;
        openAliveMaxMs?: number;
        exitedHoldMs?: number;
        maxVisibleCards?: number;
    },
): { cards: BrowserAuthHudCard[]; hiddenCount: number; nextExpiryMs?: number } {
    if (!signals || options.isAppFocused?.()) return { cards: [], hiddenCount: 0 };
    const aliveMaxMs = options.aliveMaxMs ?? HUD_ALIVE_MAX_MS;
    const openAliveMaxMs = options.openAliveMaxMs ?? HUD_OPEN_ALIVE_MAX_MS;
    const exitedHoldMs = options.exitedHoldMs ?? HUD_EXITED_HOLD_MS;
    const limit = Math.max(
        1,
        Math.min(
            Math.trunc(options.maxVisibleCards ?? BROWSER_AUTH_HUD_LAYOUT.maxVisibleCards) || 1,
            BROWSER_AUTH_HUD_LAYOUT.maxVisibleCards,
        ),
    );
    const candidates: Array<{ card: BrowserAuthHudCard; expiresAt?: number }> = [];
    for (const [sessionId, signal] of Object.entries(signals.sessions)) {
        if (options.isSessionShown(sessionId)) continue;
        const auth = signal.browserAuth;
        if (auth) {
            const isPlainOpen = auth.kind === 'open' && !auth.userCode;
            const aliveLimitMs = isPlainOpen ? openAliveMaxMs : aliveMaxMs;
            const expiresAt = auth.since + (auth.isRequesterAlive ? aliveLimitMs : exitedHoldMs);
            if (options.now < expiresAt) {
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
        }
        const keychain = signal.keychainPrompt;
        if (keychain) {
            candidates.push({
                card: {
                    id: `keychain:${sessionId}:${keychain.pid}:${keychain.since}`,
                    sessionId,
                    kind: 'keychain',
                    ...(keychain.executable && { executable: keychain.executable }),
                    command: keychain.command,
                    cwd: '',
                    sessionTitle: keychain.sessionTitle,
                    projectTitle: keychain.projectTitle,
                    ...(keychain.provider && { provider: keychain.provider }),
                    since: keychain.since,
                },
            });
        }
    }
    const visible =
        candidates.length > limit
            ? candidates
                  .toSorted(
                      (left, right) =>
                          hudCardPriority(right.card) - hudCardPriority(left.card) ||
                          right.card.since - left.card.since ||
                          right.card.id.localeCompare(left.card.id),
                  )
                  .slice(0, limit)
            : candidates;
    visible.sort(
        (left, right) =>
            left.card.since - right.card.since || left.card.id.localeCompare(right.card.id),
    );
    if (visible.length === 0) return { cards: [], hiddenCount: 0 };
    const hiddenCount = Math.max(0, candidates.length - visible.length);
    const expiryTimes = candidates
        .map((item) => item.expiresAt)
        .filter((expiresAt): expiresAt is number => expiresAt !== undefined);
    if (expiryTimes.length === 0) {
        return { cards: visible.map((item) => item.card), hiddenCount };
    }
    const nextExpiryAt = Math.min(...expiryTimes);
    return {
        cards: visible.map((item) => item.card),
        hiddenCount,
        nextExpiryMs: Math.max(0, nextExpiryAt - options.now),
    };
}
