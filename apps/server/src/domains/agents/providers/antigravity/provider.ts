import { stat } from 'node:fs/promises';

import { agentProviderCatalog, CaxriError } from '@caxri/protocol';
import { expandLaunchArguments } from '@caxri/utils';

import type { AgentProviderDescriptor } from '../../contract';
import { isOpaqueAgentSessionId } from '../../contract';
import { agentTitleContextFromMessages } from '../../title/context';
import { AGENT_TITLE_SYSTEM_INSTRUCTIONS } from '../../title/generation';
import { readAntigravityThroughput } from './conversation/throughput';
import { readAntigravityConversation } from './conversation-database';
import { antigravityDelegationAdapter } from './delegation';
import { antigravityHookAdapter } from './hooks';
import { generateAntigravityLowCostText } from './low-cost-generation';
import { antigravityConversationPath, locateAntigravityTranscript } from './paths';
import { antigravityActionAdapter } from './skills/actions';
import { readAntigravityState } from './state';

/**
 * Arguments that would let the user's launch settings pick another conversation or leave the interactive TUI, which
 * Caxri owns: identity comes from hooks and `--conversation`, and the PTY must stay interactive. `-r` and `--resume`
 * are `agy` 1.5.16's aliases for `--conversation`. `--remote-agent` runs the conversation on a remote agent, so no
 * local conversation database exists to restore, search, or bill. `--hub` and `--hub-port` (`agy` 1.6.0) serve a local
 * Web UI instead of the interactive terminal UI.
 */
const CONFLICTING_ARGUMENTS = new Set([
    '--',
    '--conversation',
    '-r',
    '--resume',
    '--remote-agent',
    '--hub',
    '--hub-port',
    '--continue',
    '-c',
    '--print',
    '-p',
    '--prompt',
    '--prompt-interactive',
    '-i',
    '--output-format',
    '--input-format',
]);

export const antigravityProvider: AgentProviderDescriptor = {
    id: 'antigravity',
    actions: antigravityActionAdapter,
    delegation: antigravityDelegationAdapter,
    generateTitle: (context) =>
        generateAntigravityLowCostText(
            context,
            AGENT_TITLE_SYSTEM_INSTRUCTIONS,
            'Automatic Session naming',
        ),
    /**
     * The conversation is a SQLite record, not a line-oriented transcript, so its visible messages come from the same
     * decoder the Chat history and delegation readers use.
     */
    readTitleContext: (agentSessionId, environment) => {
        if (!isOpaqueAgentSessionId(agentSessionId)) return Promise.resolve(undefined);
        const conversation = readAntigravityConversation(
            antigravityConversationPath(environment, agentSessionId),
        );
        return Promise.resolve(
            conversation && agentTitleContextFromMessages(conversation.messages),
        );
    },
    hooks: antigravityHookAdapter,
    locateTranscript: locateAntigravityTranscript,
    readState: readAntigravityState,
    readThroughput: readAntigravityThroughput,
    resumeArguments: (sessionId) => [...agentProviderCatalog.antigravity.resumeArgs, sessionId],
    /**
     * Antigravity chooses its own conversation id and reports it to the lifecycle hooks, so a fresh launch has no
     * identity to allocate. Preparation only rejects arguments that would break Caxri's ownership, proves a resumed
     * conversation exists locally, and passes the initial prompt through `-i`, the only way to start `agy`
     * interactively with a prompt.
     */
    prepareLaunch: async ({ args, environment, initialPrompt, resumeAgentSessionId }) => {
        const launchArguments = expandLaunchArguments(args);
        if (
            launchArguments.some((argument) => CONFLICTING_ARGUMENTS.has(argument.split('=', 1)[0]))
        )
            throw new CaxriError(
                'VALIDATION',
                'Caxri manages Antigravity conversation identity and the interactive terminal',
            );
        if (resumeAgentSessionId) {
            let isExists = false;
            try {
                isExists =
                    isOpaqueAgentSessionId(resumeAgentSessionId) &&
                    (
                        await stat(antigravityConversationPath(environment, resumeAgentSessionId))
                    ).isFile();
            } catch {
                // Missing or inaccessible provider state cannot authorize a fresh conversation on restore.
            }
            if (!isExists)
                throw new CaxriError(
                    'UNAVAILABLE',
                    'The original Antigravity conversation is unavailable locally',
                    { reason: 'agent_session_unavailable' },
                );
        }
        return {
            ...(resumeAgentSessionId && { agentSessionId: resumeAgentSessionId }),
            args: [
                ...launchArguments,
                ...(resumeAgentSessionId
                    ? antigravityProvider.resumeArguments(resumeAgentSessionId)
                    : []),
                ...(initialPrompt ? ['-i', initialPrompt] : []),
            ],
        };
    },
};
