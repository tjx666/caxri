import type { AgentProvider, AppSettings, UsageLimit } from '@caxri/protocol';
import { defaultAppSettings } from '@caxri/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    openAgentSignInTerminal: vi.fn(),
    pushToast: vi.fn(),
    revealChatWorkspace: vi.fn(),
    tryCommand: vi.fn((_label: string, run: () => Promise<void>) => run()),
    writeClipboardText: vi.fn(),
}));

vi.mock('../terminal/agent-sign-in', () => ({
    openAgentSignInTerminal: mocks.openAgentSignInTerminal,
}));
vi.mock('../navigation-rail/navigation-commands', () => ({
    revealChatWorkspace: mocks.revealChatWorkspace,
}));
vi.mock('../../lib/clipboard', () => ({
    writeClipboardText: mocks.writeClipboardText,
}));
vi.mock('../../stores/toasts', () => ({
    pushToast: mocks.pushToast,
    tryCommand: mocks.tryCommand,
}));

import type { AgentReadiness } from '../terminal/new-terminal-agent';
import { signInProviderFromAccounts } from './accounts-client';
import {
    accountsQuotaWarning,
    partitionAccountProviders,
    shouldShowClaudeWindowsSection,
} from './status';

const NOW = 1_750_000_000_000;

function makeLimit(provider: AgentProvider, overrides: Partial<UsageLimit> = {}): UsageLimit {
    return {
        observedAt: NOW - 60_000,
        provider,
        windows: [
            {
                resetsAt: NOW + 3_600_000,
                scope: 'session',
                usedPercent: 40,
                windowMinutes: 300,
            },
        ],
        ...overrides,
    };
}

describe('accounts-status', () => {
    it('partitions explicitly missing CLIs without observed limits into the uninstalled tier', () => {
        const readiness: AgentReadiness = new Map([
            ['codex', 'signInRequired'],
            ['grok', 'notInstalled'],
            ['antigravity', 'notInstalled'],
        ]);
        const limits = new Map<AgentProvider, UsageLimit>([
            ['antigravity', makeLimit('antigravity')],
        ]);

        const result = partitionAccountProviders(readiness, limits);

        expect(result.active).toEqual(['claude', 'codex', 'antigravity']);
        expect(result.uninstalled).toEqual(['grok']);
    });

    it('surfaces a Rail warning only for active nearly-spent windows, guard caps, or expiring reset credits', () => {
        const providerSettings: AppSettings['agents.providers'] = structuredClone(
            defaultAppSettings['agents.providers'],
        );
        providerSettings.codex.usageGuard = { fiveHourMaxPercent: 75, weeklyMaxPercent: null };

        // Healthy usage produces no Rail dot.
        expect(accountsQuotaWarning([makeLimit('claude')], providerSettings, NOW)).toBeUndefined();

        // Already-reset windows are ignored even when their old percentage was high.
        const resetLimit = makeLimit('claude', {
            windows: [
                {
                    resetsAt: NOW - 1_000,
                    scope: 'session',
                    usedPercent: 98,
                    windowMinutes: 300,
                },
            ],
        });
        expect(accountsQuotaWarning([resetLimit], providerSettings, NOW)).toBeUndefined();

        // Reaching a custom Usage Guard threshold raises a limit warning.
        const guardedCodex = makeLimit('codex', {
            windows: [
                {
                    resetsAt: NOW + 3_600_000,
                    scope: 'session',
                    usedPercent: 75,
                    windowMinutes: 300,
                },
            ],
        });
        expect(accountsQuotaWarning([guardedCodex], providerSettings, NOW)).toEqual({
            kind: 'limit',
            provider: 'codex',
        });

        // Hard 90% ceiling raises a limit warning even without a custom guard.
        const nearCapClaude = makeLimit('claude', {
            windows: [
                {
                    resetsAt: NOW + 3_600_000,
                    scope: 'session',
                    usedPercent: 90,
                    windowMinutes: 300,
                },
            ],
        });
        expect(accountsQuotaWarning([nearCapClaude], providerSettings, NOW)).toEqual({
            kind: 'limit',
            provider: 'claude',
        });

        // Expiring Codex reset credit warns when no window is low.
        const expiringCreditCodex = makeLimit('codex', {
            resetCredits: {
                availableCount: 1,
                nextExpiresAt: NOW + 60 * 60_000,
            },
        });
        expect(accountsQuotaWarning([expiringCreditCodex], providerSettings, NOW)).toEqual({
            kind: 'resetCredit',
            provider: 'codex',
        });
    });

    it('hides the Claude 5-hour window section when Claude is missing or signed out', () => {
        expect(shouldShowClaudeWindowsSection(new Map())).toBe(true);
        expect(shouldShowClaudeWindowsSection(new Map([['codex', 'signInRequired']]))).toBe(true);
        expect(shouldShowClaudeWindowsSection(new Map([['claude', 'notInstalled']]))).toBe(false);
        expect(shouldShowClaudeWindowsSection(new Map([['claude', 'signInRequired']]))).toBe(false);
    });
});

describe('signInProviderFromAccounts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('reveals Chat and opens a sign-in Terminal when a Session is selected', async () => {
        await signInProviderFromAccounts('claude auth login', 'session-1');

        expect(mocks.revealChatWorkspace).toHaveBeenCalledOnce();
        expect(mocks.openAgentSignInTerminal).toHaveBeenCalledWith(
            'session-1',
            'claude auth login',
        );
        expect(mocks.writeClipboardText).not.toHaveBeenCalled();
    });

    it('copies the sign-in command and posts a toast when no Session exists yet', async () => {
        await signInProviderFromAccounts('codex login', undefined);

        expect(mocks.revealChatWorkspace).not.toHaveBeenCalled();
        expect(mocks.openAgentSignInTerminal).not.toHaveBeenCalled();
        expect(mocks.writeClipboardText).toHaveBeenCalledWith('codex login');
        expect(mocks.pushToast).toHaveBeenCalledWith(
            'info',
            expect.stringContaining('codex login'),
            { history: false },
        );
    });
});
