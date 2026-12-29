import type { SessionBrowserAuth, SessionKeychainPrompt, SessionSignals } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { BROWSER_AUTH_HUD_LAYOUT } from '../../../shared/browser-auth-hud';
import {
    computeBrowserAuthHudBounds,
    HUD_ALIVE_MAX_MS,
    HUD_CURSOR_PROXIMITY_PX,
    HUD_EXITED_HOLD_MS,
    HUD_OPEN_ALIVE_MAX_MS,
    HUD_OVERFLOW_PILL_HEIGHT,
    isCursorNearHudCards,
    maxVisibleHudCardsForWorkArea,
    selectVisibleHudCards,
} from '../layout';

function auth(overrides: Partial<SessionBrowserAuth> & { id: string }): SessionBrowserAuth {
    return {
        kind: 'login',
        host: 'auth.example.com',
        command: 'cloudflared access login',
        cwd: '~/demo',
        sessionTitle: 'Deploy',
        projectTitle: 'demo',
        pid: 123,
        isRequesterAlive: true,
        since: 1_000,
        ...overrides,
    };
}

function keychain(overrides?: Partial<SessionKeychainPrompt>): SessionKeychainPrompt {
    return {
        command: 'bun run cli login',
        executable: 'bun',
        pid: 456,
        projectTitle: 'demo',
        provider: 'claude',
        sessionTitle: 'Deploy',
        since: 1_000,
        ...overrides,
    };
}

describe('computeBrowserAuthHudBounds', () => {
    it('anchors at bottom-left of workArea and grows upward with a fixed bottom edge', () => {
        const workArea = { x: 100, y: 30, width: 1440, height: 900 };
        const one = computeBrowserAuthHudBounds(workArea, 1);
        expect(one.width).toBe(
            BROWSER_AUTH_HUD_LAYOUT.cardWidth + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX * 2,
        );
        expect(one.x + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX).toBe(
            workArea.x + BROWSER_AUTH_HUD_LAYOUT.leftOffset,
        );
        expect(one.y + one.height - BROWSER_AUTH_HUD_LAYOUT.shadowPaddingBottom).toBe(
            workArea.y + workArea.height - BROWSER_AUTH_HUD_LAYOUT.bottomOffset,
        );

        const two = computeBrowserAuthHudBounds(workArea, 2);
        expect(two.height - one.height).toBe(
            BROWSER_AUTH_HUD_LAYOUT.cardHeight + BROWSER_AUTH_HUD_LAYOUT.cardGap,
        );
        expect(two.y + two.height).toBe(one.y + one.height);
        expect(two.x).toBe(one.x);

        const twoWithOverflow = computeBrowserAuthHudBounds(workArea, 2, true);
        expect(twoWithOverflow.height - two.height).toBe(
            HUD_OVERFLOW_PILL_HEIGHT + BROWSER_AUTH_HUD_LAYOUT.cardGap,
        );
        expect(twoWithOverflow.y + twoWithOverflow.height).toBe(two.y + two.height);

        const leftDisplay = { x: -1440, y: 0, width: 1440, height: 900 };
        const left = computeBrowserAuthHudBounds(leftDisplay, 1);
        expect(left.x + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX).toBe(
            leftDisplay.x + BROWSER_AUTH_HUD_LAYOUT.leftOffset,
        );
        expect(left.y + left.height - BROWSER_AUTH_HUD_LAYOUT.shadowPaddingBottom).toBe(
            leftDisplay.y + leftDisplay.height - BROWSER_AUTH_HUD_LAYOUT.bottomOffset,
        );
    });

    it('caps stack count at maxVisibleCards and clamps width and height to tiny displays', () => {
        const small = { x: 20, y: 10, width: 400, height: 300 };
        expect(maxVisibleHudCardsForWorkArea(small)).toBe(2);
        const bounds = computeBrowserAuthHudBounds(small, 10);
        expect(bounds.width).toBeLessThanOrEqual(small.width);
        expect(bounds.height).toBeLessThanOrEqual(small.height);
        expect(bounds.x).toBeGreaterThanOrEqual(small.x);
        expect(bounds.y).toBeGreaterThanOrEqual(small.y);
    });
});

describe('isCursorNearHudCards', () => {
    const windowBounds = { x: 1_000, y: 700, width: 568, height: 150 };
    const cardLeft = windowBounds.x + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX;
    const cardRight = windowBounds.x + windowBounds.width - BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX;
    const cardTop = windowBounds.y + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingTop;
    const cardBottom =
        windowBounds.y + windowBounds.height - BROWSER_AUTH_HUD_LAYOUT.shadowPaddingBottom;

    it('returns true inside the card rectangle and within the proximity margin', () => {
        expect(isCursorNearHudCards({ x: cardLeft + 10, y: cardTop + 10 }, windowBounds)).toBe(
            true,
        );
        expect(
            isCursorNearHudCards(
                { x: cardLeft - HUD_CURSOR_PROXIMITY_PX, y: cardTop },
                windowBounds,
            ),
        ).toBe(true);
        expect(
            isCursorNearHudCards(
                { x: cardRight, y: cardBottom + HUD_CURSOR_PROXIMITY_PX },
                windowBounds,
            ),
        ).toBe(true);
    });

    it('returns false outside the proximity margin including outer shadow gutters', () => {
        expect(
            isCursorNearHudCards(
                { x: cardLeft - HUD_CURSOR_PROXIMITY_PX - 1, y: cardTop },
                windowBounds,
            ),
        ).toBe(false);
        expect(
            isCursorNearHudCards(
                { x: cardLeft, y: cardBottom + HUD_CURSOR_PROXIMITY_PX + 1 },
                windowBounds,
            ),
        ).toBe(false);
        expect(isCursorNearHudCards({ x: 0, y: 0 }, windowBounds)).toBe(false);
    });
});

describe('selectVisibleHudCards', () => {
    it('filters focused sessions, applies alive/exited caps, sorts oldest-first, and returns nextExpiryMs', () => {
        const signals: SessionSignals = {
            sessions: {
                focused: { browserAuth: auth({ id: 'focused', since: 500 }) },
                newer: { browserAuth: auth({ id: 'newer', since: 3_000 }) },
                exited: {
                    browserAuth: auth({ id: 'exited', since: 2_000, isRequesterAlive: false }),
                },
                staleExited: {
                    browserAuth: auth({
                        id: 'stale',
                        since: 0,
                        isRequesterAlive: false,
                    }),
                },
            },
        };
        const now = HUD_EXITED_HOLD_MS + 1_000;
        const result = selectVisibleHudCards(signals, {
            now,
            isSessionShown: (id) => id === 'focused',
        });
        expect(result.cards.map((card) => card.id)).toEqual(['exited', 'newer']);
        // `exited` expires at 2_000 + 20_000 = 22_000; `now` is 21_000.
        expect(result.nextExpiryMs).toBe(1_000);

        const afterAliveCap = selectVisibleHudCards(signals, {
            now: 3_000 + HUD_ALIVE_MAX_MS,
            isSessionShown: () => false,
        });
        expect(afterAliveCap.cards).toEqual([]);
        expect(afterAliveCap.nextExpiryMs).toBeUndefined();
    });

    it('prioritizes actionable cards over open notifications when truncating and orders visible oldest-first', () => {
        const signals: SessionSignals = {
            sessions: {
                open1: { browserAuth: auth({ id: 'open-1', kind: 'open', since: 1_000 }) },
                open2: { browserAuth: auth({ id: 'open-2', kind: 'open', since: 2_000 }) },
                login: { browserAuth: auth({ id: 'login', kind: 'login', since: 3_000 }) },
                approval: { browserAuth: auth({ id: 'approval', kind: 'approval', since: 4_000 }) },
                codeOpen: {
                    browserAuth: auth({
                        id: 'code-open',
                        kind: 'open',
                        userCode: 'ABCD-1234',
                        since: 5_000,
                    }),
                },
            },
        };
        const result = selectVisibleHudCards(signals, {
            now: 6_000,
            isSessionShown: () => false,
            maxVisibleCards: 3,
        });
        expect(result.cards.map((card) => card.id)).toEqual(['login', 'approval', 'code-open']);
        expect(result.hiddenCount).toBe(2);
    });

    it('uses the shorter alive TTL for plain open cards while keeping 120s for blocking login/approval/code cards', () => {
        const signals: SessionSignals = {
            sessions: {
                plainOpen: { browserAuth: auth({ id: 'plain-open', kind: 'open', since: 1_000 }) },
                codeOpen: {
                    browserAuth: auth({
                        id: 'code-open',
                        kind: 'open',
                        userCode: 'WXYZ-9876',
                        since: 1_000,
                    }),
                },
                login: { browserAuth: auth({ id: 'login', kind: 'login', since: 1_000 }) },
            },
        };
        const beforeOpenExpiry = selectVisibleHudCards(signals, {
            now: 1_000 + HUD_OPEN_ALIVE_MAX_MS - 1_000,
            isSessionShown: () => false,
        });
        expect(beforeOpenExpiry.cards.map((card) => card.id)).toEqual([
            'code-open',
            'login',
            'plain-open',
        ]);
        expect(beforeOpenExpiry.nextExpiryMs).toBe(1_000);

        const afterOpenExpiry = selectVisibleHudCards(signals, {
            now: 1_000 + HUD_OPEN_ALIVE_MAX_MS,
            isSessionShown: () => false,
        });
        expect(afterOpenExpiry.cards.map((card) => card.id)).toEqual(['code-open', 'login']);
        expect(afterOpenExpiry.hiddenCount).toBe(0);
        expect(afterOpenExpiry.nextExpiryMs).toBe(HUD_ALIVE_MAX_MS - HUD_OPEN_ALIVE_MAX_MS);
    });

    it('returns no cards when any Caxri window is focused', () => {
        const signals: SessionSignals = {
            sessions: {
                other: { browserAuth: auth({ id: 'other', since: 1_000 }) },
                blocked: { keychainPrompt: keychain({ since: 1_500 }) },
            },
        };
        expect(
            selectVisibleHudCards(signals, {
                now: 2_000,
                isAppFocused: () => true,
                isSessionShown: () => false,
            }),
        ).toEqual({ cards: [], hiddenCount: 0 });
    });

    it('includes keychain cards without a 120s cutoff, stacks with browserAuth on the same Session, and hides shown Sessions', () => {
        const signals: SessionSignals = {
            sessions: {
                shared: {
                    keychainPrompt: keychain({ pid: 456, since: 1_000 }),
                    browserAuth: auth({ id: 'auth-shared', since: 2_000 }),
                },
                shown: {
                    keychainPrompt: keychain({ pid: 789, since: 500 }),
                },
            },
        };
        const result = selectVisibleHudCards(signals, {
            now: 3_000,
            isSessionShown: (id) => id === 'shown',
        });
        expect(result.cards.map((card) => ({ id: card.id, kind: card.kind }))).toEqual([
            { id: 'keychain:shared:456:1000', kind: 'keychain' },
            { id: 'auth-shared', kind: 'login' },
        ]);
        expect(result.cards[0]).toMatchObject({
            executable: 'bun',
            command: 'bun run cli login',
            projectTitle: 'demo',
            provider: 'claude',
            sessionTitle: 'Deploy',
        });
        expect(result.nextExpiryMs).toBe(2_000 + HUD_ALIVE_MAX_MS - 3_000);

        const afterBrowserCap = selectVisibleHudCards(signals, {
            now: 2_000 + HUD_ALIVE_MAX_MS + 10_000,
            isSessionShown: (id) => id === 'shown',
        });
        expect(afterBrowserCap.cards.map((card) => card.kind)).toEqual(['keychain']);
        expect(afterBrowserCap.nextExpiryMs).toBeUndefined();
    });

    it('ranks active keychain prompts ahead of login, approval, and open cards when truncating', () => {
        const signals: SessionSignals = {
            sessions: {
                open: { browserAuth: auth({ id: 'open', kind: 'open', since: 5_000 }) },
                login: { browserAuth: auth({ id: 'login', kind: 'login', since: 3_000 }) },
                approval: { browserAuth: auth({ id: 'approval', kind: 'approval', since: 4_000 }) },
                keychain: { keychainPrompt: keychain({ pid: 99, since: 1_000 }) },
            },
        };
        const result = selectVisibleHudCards(signals, {
            now: 6_000,
            isSessionShown: () => false,
            maxVisibleCards: 2,
        });
        expect(result.cards.map((card) => card.id)).toEqual([
            'keychain:keychain:99:1000',
            'approval',
        ]);
        expect(result.hiddenCount).toBe(2);
    });
});
