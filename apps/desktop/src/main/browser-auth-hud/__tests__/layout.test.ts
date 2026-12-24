import type { SessionBrowserAuth, SessionSignals } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { BROWSER_AUTH_HUD_LAYOUT } from '../../../shared/browser-auth-hud';
import {
    computeBrowserAuthHudBounds,
    HUD_ALIVE_MAX_MS,
    HUD_EXITED_HOLD_MS,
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

describe('computeBrowserAuthHudBounds', () => {
    it('centers horizontally and positions the first card border 18px below workArea.y', () => {
        const workArea = { x: 100, y: 30, width: 1440, height: 900 };
        const one = computeBrowserAuthHudBounds(workArea, 1);
        expect(one.width).toBe(
            BROWSER_AUTH_HUD_LAYOUT.cardWidth + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingX * 2,
        );
        expect(one.x).toBe(Math.round(100 + (1440 - one.width) / 2));
        expect(one.y + BROWSER_AUTH_HUD_LAYOUT.shadowPaddingTop).toBe(
            workArea.y + BROWSER_AUTH_HUD_LAYOUT.topOffset,
        );
        const two = computeBrowserAuthHudBounds(workArea, 2);
        expect(two.height - one.height).toBe(
            BROWSER_AUTH_HUD_LAYOUT.cardHeight + BROWSER_AUTH_HUD_LAYOUT.cardGap,
        );
    });

    it('caps stack count at maxVisibleCards and clamps to tiny displays', () => {
        const small = { x: 0, y: 0, width: 1280, height: 300 };
        const bounds = computeBrowserAuthHudBounds(small, 10);
        expect(bounds.height).toBeLessThanOrEqual(small.height - BROWSER_AUTH_HUD_LAYOUT.topOffset);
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
});
