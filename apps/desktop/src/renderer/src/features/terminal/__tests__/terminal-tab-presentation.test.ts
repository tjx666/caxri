import { describe, expect, it } from 'vitest';

import { translate } from '../../../i18n';
import {
    abbreviateHomePath,
    terminalTabPresentation,
    terminalTabTooltip,
} from '../terminal-tab-presentation';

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

describe('abbreviateHomePath', () => {
    it('abbreviates macOS and Linux home directories to ~', () => {
        expect(abbreviateHomePath('/Users/me/demo')).toBe('~/demo');
        expect(abbreviateHomePath('/Users/me')).toBe('~');
        expect(abbreviateHomePath('/home/dev/code/caxri')).toBe('~/code/caxri');
        expect(abbreviateHomePath('/home/dev')).toBe('~');
    });

    it('leaves non-home and shared system paths untouched', () => {
        const sharedPath = ['', 'Users', 'Shared', 'project'].join('/');
        expect(abbreviateHomePath('/tmp/demo')).toBe('/tmp/demo');
        expect(abbreviateHomePath(sharedPath)).toBe(sharedPath);
        expect(abbreviateHomePath('/Users/')).toBe('/Users/');
    });
});

describe('terminalTabPresentation', () => {
    it('abbreviates home in the pinned hover tooltip without putting it into accessibleLabel', () => {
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
            labelTooltip: 'Fix login (Chat)\n~/demo',
        });
    });

    it('uses the active Workbench Root path when it differs from the owning Project', () => {
        expect(
            terminalTabPresentation(
                'Fix login',
                { provider: 'codex', surface: 'chat' },
                translate,
                {
                    pinnedAt: 1_000,
                    projectId: 'project-main',
                    rootPath: '/Users/me/code/caxri',
                    workbenchRootProjectId: 'project-worktree',
                },
                '/Users/me/code/caxri-worktrees/feat-auth',
            ),
        ).toEqual({
            accessibleLabel: 'Fix login (Chat)',
            detail: 'feat-auth',
            labelTooltip: 'Fix login (Chat)\n~/code/caxri-worktrees/feat-auth',
        });
    });

    it('keeps the Session root path when Workbench Root matches the owning Project or is missing', () => {
        expect(
            terminalTabPresentation(
                'Fix login',
                { provider: 'codex' },
                translate,
                {
                    pinnedAt: 1_000,
                    projectId: 'project-main',
                    rootPath: '/home/dev/caxri',
                    workbenchRootProjectId: 'project-main',
                },
                '/home/dev/ignored-other',
            ),
        ).toEqual({
            accessibleLabel: 'Fix login',
            detail: 'caxri',
            labelTooltip: 'Fix login\n~/caxri',
        });

        expect(
            terminalTabPresentation('Fix login', { provider: 'codex' }, translate, {
                pinnedAt: 1_000,
                projectId: 'project-main',
                rootPath: '/tmp/caxri',
                workbenchRootProjectId: 'project-worktree',
            }),
        ).toEqual({
            accessibleLabel: 'Fix login',
            detail: 'caxri',
            labelTooltip: 'Fix login\n/tmp/caxri',
        });
    });
});
