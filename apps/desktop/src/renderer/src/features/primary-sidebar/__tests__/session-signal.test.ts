import { describe, expect, it } from 'vitest';

import { sessionSignalPresentation } from '../session-signal';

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
});
