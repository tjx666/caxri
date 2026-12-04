import { DEFAULT_SESSION_TITLE } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { translate } from '../../../../i18n';
import { onePasswordRequestChipCopy } from '../one-password-request-label';

const sessions = [
    { id: 's1', title: 'Fix login page' },
    { id: 's2', title: DEFAULT_SESSION_TITLE },
    { id: 's3', title: 'Deploy preview' },
];

describe('onePasswordRequestChipCopy', () => {
    it('shows nothing while no Chat runs an op command', () => {
        expect(
            onePasswordRequestChipCopy([{ sessionId: 's1' }], sessions, translate),
        ).toBeUndefined();
    });

    it('names the asking Session and its command', () => {
        expect(
            onePasswordRequestChipCopy(
                [{ sessionId: 's1', onePasswordCommand: 'op read op://Vault/Item/field' }],
                sessions,
                translate,
            ),
        ).toEqual({
            sessionId: 's1',
            text: '1Password · Fix login page',
            description:
                '"Fix login page" is running a 1Password CLI command, so 1Password may ask you to authorize Caxri: op read op://Vault/Item/field. Click to open the Session.',
        });
    });

    it('counts each other asking Session once and translates an unnamed one', () => {
        const copy = onePasswordRequestChipCopy(
            [
                { sessionId: 's2', onePasswordCommand: 'op whoami' },
                { sessionId: 's2', onePasswordCommand: 'op vault list' },
                { sessionId: 's1', onePasswordCommand: 'op whoami' },
                { sessionId: 's3', onePasswordCommand: 'op whoami' },
            ],
            sessions,
            translate,
        );
        expect(copy?.sessionId).toBe('s2');
        expect(copy?.text).toBe('1Password · Untitled +2');
        expect(copy?.description).toMatch(/: op whoami\. .* 2 more Sessions are also calling/);
    });
});
