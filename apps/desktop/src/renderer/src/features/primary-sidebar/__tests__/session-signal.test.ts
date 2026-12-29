import { describe, expect, it } from 'vitest';

import {
    isRowBrowserAuthSignal,
    sessionRowSignalPresentation,
    sessionSignalPresentation,
} from '../session-signal';

const t = ((key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key) as never;

describe('sessionSignalPresentation', () => {
    it('shows nothing without a signal', () => {
        expect(sessionSignalPresentation(undefined, 0, t)).toEqual({});
    });

    it('names the command asking for Keychain access', () => {
        const { keychain } = sessionSignalPresentation(
            {
                keychainPrompt: {
                    command: 'node cli.js list',
                    pid: 7,
                    projectTitle: 'demo',
                    sessionTitle: 'Deploy',
                    since: 0,
                },
            },
            0,
            t,
        );
        expect(keychain?.label).toBe('primarySidebar.signal.keychain.label');
        expect(keychain?.sentence).toContain('node cli.js list');
    });

    it('falls back to a generic sentence when the command is unknown', () => {
        expect(
            sessionSignalPresentation(
                {
                    keychainPrompt: {
                        command: '',
                        pid: 7,
                        projectTitle: 'demo',
                        sessionTitle: 'Deploy',
                        since: 0,
                    },
                },
                0,
                t,
            ).keychain?.sentence,
        ).toBe('primarySidebar.signal.keychain.sentenceUnknown');
    });

    it('counts whole minutes of heat, at least one', () => {
        const heat = { cpuPercent: 190, since: 0 };
        expect(sessionSignalPresentation({ heat }, 30_000, t).heat?.sentence).toContain(
            '"minutes":1',
        );
        expect(sessionSignalPresentation({ heat }, 185_000, t).heat?.sentence).toContain(
            '"minutes":3',
        );
        expect(sessionSignalPresentation({ heat }, 0, t).heat?.sentence).toContain('"cpu":"190%"');
    });

    it('formats browser login with and without a device code', () => {
        const withCode = sessionSignalPresentation(
            {
                browserAuth: {
                    id: 'auth-1',
                    kind: 'login',
                    host: 'auth.example.com',
                    userCode: 'ABCD-1234',
                    command: 'cloudflared access login',
                    cwd: '~/project',
                    sessionTitle: 'Deploy',
                    projectTitle: 'demo',
                    pid: 123,
                    isRequesterAlive: true,
                    since: 100,
                },
            },
            200,
            t,
        );
        expect(withCode.browserAuth?.label).toBe('primarySidebar.signal.browserAuth.label.login');
        expect(withCode.browserAuth?.sentence).toContain(
            'primarySidebar.signal.browserAuth.targetWithCode',
        );
        expect(withCode.browserAuth?.sentence).toContain('ABCD-1234');
        expect(withCode.browserAuth?.sentence).toContain('cloudflared access login');

        const withoutCode = sessionSignalPresentation(
            {
                browserAuth: {
                    id: 'auth-2',
                    kind: 'approval',
                    host: 'admin.example.com',
                    command: '',
                    cwd: '~/project',
                    sessionTitle: 'Approve',
                    projectTitle: 'demo',
                    pid: 0,
                    isRequesterAlive: false,
                    since: 100,
                },
            },
            200,
            t,
        );
        expect(withoutCode.browserAuth?.label).toBe(
            'primarySidebar.signal.browserAuth.label.approval',
        );
        expect(withoutCode.browserAuth?.sentence).toContain('admin.example.com');
        expect(withoutCode.browserAuth?.sentence).toContain(
            'primarySidebar.signal.browserAuth.sentence ',
        );
    });

    it('keeps plain opened links in the hover card while omitting them from row markers', () => {
        const openAuth = {
            id: 'auth-open',
            kind: 'open' as const,
            host: 'docs.example.com',
            command: 'open https://docs.example.com',
            cwd: '~/project',
            sessionTitle: 'Docs',
            projectTitle: 'demo',
            pid: 0,
            isRequesterAlive: false,
            since: 100,
        };
        const loginAuth = { ...openAuth, id: 'auth-login', kind: 'login' as const };
        const approvalAuth = { ...openAuth, id: 'auth-approval', kind: 'approval' as const };

        expect(isRowBrowserAuthSignal(undefined)).toBe(false);
        expect(isRowBrowserAuthSignal(openAuth)).toBe(false);
        expect(isRowBrowserAuthSignal(loginAuth)).toBe(true);
        expect(isRowBrowserAuthSignal(approvalAuth)).toBe(true);

        const cardPresentation = sessionSignalPresentation({ browserAuth: openAuth }, 200, t);
        expect(cardPresentation.browserAuth?.label).toBe(
            'primarySidebar.signal.browserAuth.label.open',
        );
        expect(cardPresentation.browserAuth?.sentence).toContain('docs.example.com');

        const rowOpenOnly = sessionRowSignalPresentation({ browserAuth: openAuth }, 200, t);
        expect(rowOpenOnly).toEqual({});

        const rowOpenWithHeat = sessionRowSignalPresentation(
            {
                browserAuth: openAuth,
                heat: { cpuPercent: 160, since: 0 },
            },
            125_000,
            t,
        );
        expect(rowOpenWithHeat.browserAuth).toBeUndefined();
        expect(rowOpenWithHeat.heat?.sentence).toContain('"minutes":2');

        const rowLogin = sessionRowSignalPresentation({ browserAuth: loginAuth }, 200, t);
        expect(rowLogin.browserAuth?.label).toBe('primarySidebar.signal.browserAuth.label.login');
    });
});
