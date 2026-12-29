import { DEFAULT_SESSION_TITLE } from '@caxri/protocol';
import type { BrowserAuthHudCard } from '@desktop-shared/browser-auth-hud';
import { describe, expect, it } from 'vitest';

import { formatBrowserAuthCardCopy } from '../browser-auth-hud-copy';

const t = ((key: string) => key) as never;

function card(overrides?: Partial<BrowserAuthHudCard>): BrowserAuthHudCard {
    return {
        id: 'card-1',
        sessionId: 'session-1',
        kind: 'login',
        host: 'auth.example.com',
        userCode: 'ABCD-1234',
        command: 'cloudflared access login',
        cwd: '~/demo',
        sessionTitle: 'Deploy check',
        projectTitle: 'demo',
        provider: 'claude',
        since: 1_000,
        ...overrides,
    };
}

describe('formatBrowserAuthCardCopy', () => {
    it('maps kinds to tones, uses basename cwd fallback, and includes metadata and code', () => {
        expect(formatBrowserAuthCardCopy(card(), t)).toEqual({
            badgeLabel: 'browserAuthHud.badge.login',
            badgeTone: 'auth',
            meta: 'Claude · demo',
            sessionTitle: 'Deploy check',
            targetHost: 'auth.example.com',
            codeLabel: 'browserAuthHud.codeLabel',
            codeValue: 'ABCD-1234',
            footer: 'cloudflared access login',
        });
        expect(
            formatBrowserAuthCardCopy(card({ kind: 'approval', userCode: undefined }), t),
        ).toMatchObject({
            badgeLabel: 'browserAuthHud.badge.approval',
            badgeTone: 'write',
            targetHost: 'auth.example.com',
        });
        expect(
            formatBrowserAuthCardCopy(
                card({
                    kind: 'open',
                    provider: undefined,
                    projectTitle: '',
                    command: '',
                    sessionTitle: DEFAULT_SESSION_TITLE,
                }),
                t,
            ),
        ).toEqual({
            badgeLabel: 'browserAuthHud.badge.open',
            badgeTone: 'read',
            meta: 'browserAuthHud.agent.shell · demo',
            targetHost: 'auth.example.com',
            codeLabel: 'browserAuthHud.codeLabel',
            codeValue: 'ABCD-1234',
            footer: '~/demo',
        });
    });

    it('formats keychain cards with executable name and sensible fallbacks', () => {
        expect(
            formatBrowserAuthCardCopy(
                card({
                    kind: 'keychain',
                    host: undefined,
                    userCode: undefined,
                    executable: 'bun',
                    command: 'bun run cli login',
                    cwd: '',
                }),
                t,
            ),
        ).toEqual({
            badgeLabel: 'browserAuthHud.badge.keychain',
            badgeTone: 'write',
            meta: 'Claude · demo',
            sessionTitle: 'Deploy check',
            targetHost: 'browserAuthHud.keychainTarget',
            processName: 'bun',
            footer: 'bun run cli login',
        });

        expect(
            formatBrowserAuthCardCopy(
                card({
                    kind: 'keychain',
                    host: undefined,
                    userCode: undefined,
                    executable: 'node',
                    command: '',
                    cwd: '',
                    sessionTitle: DEFAULT_SESSION_TITLE,
                }),
                t,
            ),
        ).toEqual({
            badgeLabel: 'browserAuthHud.badge.keychain',
            badgeTone: 'write',
            meta: 'Claude · demo',
            targetHost: 'browserAuthHud.keychainTarget',
            processName: 'node',
            footer: 'node',
        });

        expect(
            formatBrowserAuthCardCopy(
                card({
                    kind: 'keychain',
                    host: undefined,
                    userCode: undefined,
                    executable: undefined,
                    command: '',
                    cwd: '',
                }),
                t,
            ),
        ).toEqual({
            badgeLabel: 'browserAuthHud.badge.keychain',
            badgeTone: 'write',
            meta: 'Claude · demo',
            sessionTitle: 'Deploy check',
            targetHost: 'browserAuthHud.keychainTarget',
            footer: 'browserAuthHud.keychainTarget',
        });
    });
});
