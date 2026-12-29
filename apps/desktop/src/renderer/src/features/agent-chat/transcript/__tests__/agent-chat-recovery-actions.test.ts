import type { AppLocale } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { translate, useLocaleStore, withLocale } from '../../../../i18n';
import { agentChatRecoveryActions, agentChatRecoveryNotice } from '../recovery/agent-chat-recovery';

const translateIn = (locale: AppLocale): typeof translate =>
    withLocale((...parameters) => {
        const previous = useLocaleStore.getState().locale;
        useLocaleStore.setState({ locale });
        try {
            return translate(...parameters);
        } finally {
            useLocaleStore.setState({ locale: previous });
        }
    }, locale);

describe('agentChatRecoveryActions', () => {
    it('puts Settings before Retry for a missing CLI', () => {
        expect(agentChatRecoveryActions({ kind: 'failed', canOpenSettings: true }, true)).toEqual([
            'openSettings',
            'retry',
        ]);
    });

    it('offers Open as Terminal only when a Terminal can be opened', () => {
        const notice = { kind: 'failed', canOpenAsTerminal: true } as const;
        expect(agentChatRecoveryActions(notice, true)).toEqual(['openAsTerminal', 'retry']);
        expect(agentChatRecoveryActions(notice, false)).toEqual(['retry']);
    });

    it('resumes a hand-over and retries everything else', () => {
        expect(agentChatRecoveryActions({ kind: 'detached' }, true)).toEqual(['resume']);
        expect(agentChatRecoveryActions({ kind: 'inUse' }, true)).toEqual(['retry']);
    });
});

describe('agentChatRecoveryNotice for a missing CLI', () => {
    it('drops the raw English detail for a missing CLI and offers Settings', () => {
        const notice = agentChatRecoveryNotice(
            {
                status: 'failed',
                failure: { reason: 'executable_not_found', detail: 'Claude CLI was not found' },
            },
            { isLoadError: false, processState: 'failed' },
            'Claude Code',
            translate,
        );
        expect(notice).toEqual({
            kind: 'failed',
            message:
                "Caxri couldn't find Claude Code. Install it, or set its location in Settings.",
            recovery: 'restart',
            canOpenSettings: true,
        });
    });
});

describe('agentChatRecoveryNotice for resume timeouts and mid-resume exits', () => {
    const failedState = { isLoadError: false, processState: 'failed' } as const;

    it('renders honest localized copy with Open as Terminal for resume_timed_out without raw English server detail', () => {
        const snapshot = {
            status: 'failed' as const,
            failure: {
                reason: 'resume_timed_out' as const,
                phase: 'session_load' as const,
                detail: 'Antigravity timed out while resuming this conversation',
            },
        };
        const enNotice = agentChatRecoveryNotice(snapshot, failedState, 'Antigravity', translate);
        expect(enNotice).toEqual({
            kind: 'failed',
            message: 'Resuming this conversation timed out. Retry, or open it as a Terminal.',
            recovery: 'restart',
            canOpenAsTerminal: true,
        });
        const zhNotice = agentChatRecoveryNotice(
            snapshot,
            failedState,
            'Antigravity',
            translateIn('zh-CN'),
        );
        expect(zhNotice).toEqual({
            kind: 'failed',
            message: '恢复此对话超时。请重试，或改为以 Terminal 打开。',
            recovery: 'restart',
            canOpenAsTerminal: true,
        });
    });

    it('maps resume-phase handshake_failed to resume_timed_out copy with Open as Terminal', () => {
        for (const phase of ['session_load', 'thread_resume', 'thread_turns_read'] as const) {
            const notice = agentChatRecoveryNotice(
                {
                    status: 'failed',
                    failure: {
                        reason: 'handshake_failed',
                        phase,
                        detail: 'Codex timed out while resuming this conversation',
                    },
                },
                failedState,
                'Codex',
                translateIn('zh-CN'),
            );
            expect(notice).toEqual({
                kind: 'failed',
                message: '恢复此对话超时。请重试，或改为以 Terminal 打开。',
                recovery: 'restart',
                canOpenAsTerminal: true,
            });
        }
    });

    it('localizes mid-resume process_exited detail and offers Open as Terminal', () => {
        const snapshot = {
            status: 'failed' as const,
            failure: {
                reason: 'process_exited' as const,
                phase: 'thread_resume' as const,
                detail: 'Codex stopped while resuming this conversation',
            },
        };
        expect(agentChatRecoveryNotice(snapshot, failedState, 'Codex', translate)).toEqual({
            kind: 'failed',
            message: 'Codex stopped unexpectedly. Retry to resume the conversation.',
            detail: 'Codex stopped while resuming this conversation. Retry, or open it as a Terminal.',
            recovery: 'restart',
            canOpenAsTerminal: true,
        });
        expect(
            agentChatRecoveryNotice(snapshot, failedState, 'Codex', translateIn('zh-CN')),
        ).toEqual({
            kind: 'failed',
            message: 'Codex 意外停止。重试即可恢复对话。',
            detail: 'Codex 在恢复此对话时停止。请重试，或改为以 Terminal 打开。',
            recovery: 'restart',
            canOpenAsTerminal: true,
        });
    });

    it('does not offer Open as Terminal for non-resume process_exited', () => {
        const notice = agentChatRecoveryNotice(
            {
                status: 'failed',
                failure: { reason: 'process_exited', phase: 'initialize' },
            },
            failedState,
            'Codex',
            translate,
        );
        expect(notice?.canOpenAsTerminal).toBeUndefined();
    });
});
