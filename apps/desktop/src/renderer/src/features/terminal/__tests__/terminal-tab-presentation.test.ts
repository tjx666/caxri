import { describe, expect, it } from 'vitest';

import { translate } from '../../../i18n';
import { terminalTabPresentation, terminalTabTooltip } from '../terminal-tab-presentation';

describe('terminalTabTooltip', () => {
    it('names the Chat view of an Agent tab', () => {
        expect(
            terminalTabTooltip('Fix login', { provider: 'codex', surface: 'chat' }, translate),
        ).toBe('Fix login (Chat)');
    });

    it('keeps the plain title for an Agent in a Terminal and for a Shell', () => {
        expect(terminalTabTooltip('Fix login', { provider: 'codex' }, translate)).toBe('Fix login');
        expect(terminalTabTooltip('zsh', { provider: undefined }, translate)).toBe('zsh');
    });
});

describe('terminalTabPresentation', () => {
    it('keeps the pinned root path in the hover tooltip without putting it into accessibleLabel', () => {
        expect(
            terminalTabPresentation(
                'Fix login',
                { provider: 'codex', surface: 'chat' },
                translate,
                { pinnedAt: 1_000, rootPath: '/Users/me/demo' },
            ),
        ).toEqual({
            accessibleLabel: 'Fix login (Chat)',
            detail: 'demo',
            labelTooltip: 'Fix login (Chat)\n/Users/me/demo',
        });
    });
});
