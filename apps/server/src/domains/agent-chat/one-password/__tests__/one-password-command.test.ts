import { describe, expect, it } from 'vitest';

import { isOnePasswordCliCall } from '../one-password-command';

describe('isOnePasswordCliCall', () => {
    it.each([
        'op read op://Vault/Item/field',
        'op',
        'OP_ACCOUNT=team op item get Login --fields password',
        'env OP_ACCOUNT=team op whoami',
        'export TOKEN=$(op read op://Vault/Item/token)',
        'TOKEN=`op read op://Vault/Item/token` bun run deploy',
        'cd app && op run --env-file .env -- bun dev',
        'cat refs.txt | op inject',
        "/bin/zsh -lc 'op read op://Vault/Item/field'",
        'zsh -i -c "op signin"',
        '/opt/homebrew/bin/op vault list',
        'echo start\nop read op://Vault/Item/field',
        '(op whoami)',
    ])('detects a 1Password CLI call in %j', (command) => {
        expect(isOnePasswordCliCall(command)).toBe(true);
    });

    it.each([
        'shop list',
        'git log --oneline',
        'bun run op-cli',
        'grep op README.md',
        'ls ./op/',
        'git commit -m "refactor op handling"',
        'cat op.txt',
        'npm run open',
    ])('ignores %j', (command) => {
        expect(isOnePasswordCliCall(command)).toBe(false);
    });
});
