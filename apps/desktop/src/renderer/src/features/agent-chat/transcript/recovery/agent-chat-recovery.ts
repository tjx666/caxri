import type { AgentChatFailurePhase, AgentChatSnapshot, ProcessState } from '@caxri/protocol';
import { agentChatFailureMessage } from '@caxri/protocol';

import type { Translate } from '../../../../i18n';
import { getTerminalExitPresentation } from '../../../terminal/terminal-exit-presentation';

/**
 * Why the Chat cannot continue here, for the banner above the composer. `recovery` is what its one action does:
 * `restart` relaunches the provider on its bound conversation, which clears a failure and ends a hand-over; `reload`
 * reads a projection that never loaded again. `inUse` is a conversation another client of the provider holds open: like
 * `detached` it is not a fault, so it reads in the neutral tone, while its action is a retry after the user closes the
 * other client.
 */
export interface AgentChatRecoveryNotice {
    kind: 'detached' | 'failed' | 'inUse';
    message: string;
    detail?: string;
    recovery: 'reload' | 'restart';
    /**
     * Offers reopening the conversation in the provider's own TUI as a second way out, for a failure during resume that
     * the Chat surface cannot explain further.
     */
    canOpenAsTerminal?: true;
    /**
     * Offers Settings at the Agent's Executable row, for a provider Caxri could not find on this computer. Retry stays
     * beside it: installing the CLI is the other way out.
     */
    canOpenSettings?: true;
}

/**
 * One action a recovery banner can offer.
 */
export type AgentChatRecoveryAction = 'openAsTerminal' | 'openSettings' | 'resume' | 'retry';

/**
 * The banner's actions in display order: the notice's own way out first (Settings for a missing CLI, the provider's own
 * Terminal for a conversation that would not resume), then the recovery itself. A hand-over resumes; everything else
 * retries. Open as Terminal needs a Terminal to open, so it drops when `canOpenAsTerminal` is false.
 */
export function agentChatRecoveryActions(
    notice: Pick<AgentChatRecoveryNotice, 'canOpenAsTerminal' | 'canOpenSettings' | 'kind'>,
    canOpenAsTerminal: boolean,
): AgentChatRecoveryAction[] {
    return [
        ...(notice.canOpenSettings ? (['openSettings'] as const) : []),
        ...(canOpenAsTerminal && notice.canOpenAsTerminal ? (['openAsTerminal'] as const) : []),
        notice.kind === 'detached' ? 'resume' : 'retry',
    ];
}

/**
 * The banner body for a conversation the provider could not resume. The heading already says that it failed, and the
 * provider's own detail only says so again (`Claude could not resume this conversation`), so the body names the cause
 * Caxri knows and the next step instead.
 */
export function agentChatResumeFailureDetail(providerName: string, t: Translate): string {
    return t('agentChat.timeline.resumeFailureDetail', { provider: providerName });
}

const RESUME_FAILURE_PHASES: ReadonlySet<AgentChatFailurePhase> = new Set([
    'session_load',
    'thread_resume',
    'thread_turns_read',
]);

function isResumeFailurePhase(phase: AgentChatFailurePhase | undefined): boolean {
    return phase !== undefined && RESUME_FAILURE_PHASES.has(phase);
}

/**
 * The banner the Chat shows instead of a working composer, or `undefined` when it can continue. A detached Chat uses
 * the PTY recovery bar's copy, so both Terminal surfaces describe a hand-over the same way. The hand-over wins over a
 * provider failure: it is the newer fact, and the same restart recovers both.
 */
export function agentChatRecoveryNotice(
    snapshot: Pick<AgentChatSnapshot, 'failure' | 'status'> | undefined,
    state: { isLoadError: boolean; processState: ProcessState | undefined },
    providerName: string,
    t: Translate,
): AgentChatRecoveryNotice | undefined {
    if (state.processState === 'detached')
        return {
            kind: 'detached',
            message:
                getTerminalExitPresentation('detached', undefined, undefined, undefined, t)
                    ?.label ?? t('agentChat.timeline.detached'),
            recovery: 'restart',
        };
    const isFailed = snapshot?.status === 'failed';
    if (!isFailed && !state.isLoadError) return undefined;
    /**
     * A failed provider stays failed on read so a broken CLI is not relaunched by every render; only a restart clears
     * the failure and resumes the bound conversation.
     */
    const recovery = isFailed ? 'restart' : 'reload';
    if (!snapshot?.failure)
        return { kind: 'failed', message: t('agentChat.timeline.loadFailed'), recovery };
    const { detail, phase, reason } = snapshot.failure;
    if (reason === 'conversation_in_use')
        return {
            kind: 'inUse',
            message: agentChatFailureMessage(
                'conversation_in_use',
                { providerName, surface: 'desktop' },
                t,
            ),
            // The provider's own detail only restates the heading, so the body names the way out instead.
            detail: t('agentChat.timeline.inUseDetail'),
            recovery,
        };
    if (reason === 'resume_failed')
        return {
            kind: 'failed',
            message: agentChatFailureMessage(
                'resume_failed',
                { providerName, surface: 'desktop' },
                t,
            ),
            detail: agentChatResumeFailureDetail(providerName, t),
            recovery,
            canOpenAsTerminal: true,
        };
    if (
        reason === 'resume_timed_out' ||
        (reason === 'handshake_failed' && isResumeFailurePhase(phase))
    )
        return {
            kind: 'failed',
            message: agentChatFailureMessage(
                'resume_timed_out',
                { providerName, surface: 'desktop' },
                t,
            ),
            recovery,
            canOpenAsTerminal: true,
        };
    if (reason === 'process_exited' && isResumeFailurePhase(phase))
        return {
            kind: 'failed',
            message: agentChatFailureMessage(
                'process_exited',
                { providerName, surface: 'desktop' },
                t,
            ),
            detail: t('agentChat.timeline.resumeProcessExitedDetail', { provider: providerName }),
            recovery,
            canOpenAsTerminal: true,
        };
    /**
     * The provider's own detail for a missing CLI is an English line ("Claude CLI was not found") that only restates
     * the localized heading, so it is dropped; the heading already names the way out.
     */
    if (reason === 'executable_not_found')
        return {
            kind: 'failed',
            message: agentChatFailureMessage(
                'executable_not_found',
                { providerName, surface: 'desktop' },
                t,
            ),
            recovery,
            canOpenSettings: true,
        };
    /**
     * The provider's own detail when no models loaded only restates the localized heading in English, so it is dropped;
     * the heading already tells the user to check network and sign-in status.
     */
    if (reason === 'models_unavailable')
        return {
            kind: 'failed',
            message: agentChatFailureMessage(
                'models_unavailable',
                { providerName, surface: 'desktop' },
                t,
            ),
            recovery,
        };
    return {
        kind: 'failed',
        message: agentChatFailureMessage(reason, { providerName, surface: 'desktop' }, t),
        ...(detail && { detail }),
        recovery,
    };
}
