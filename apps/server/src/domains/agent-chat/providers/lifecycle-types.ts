import type { AgentLifecycleSignal } from '../../agents';

/**
 * Subset of `AgentLifecycleSignal['phase']` emitted by structured Chat provider sessions.
 */
type ChatLifecyclePhase = Extract<
    AgentLifecycleSignal['phase'],
    | 'attentionRequested'
    | 'attentionResolved'
    | 'compactionFinished'
    | 'compactionStarted'
    | 'sessionIdentified'
    | 'shellToolFailed'
    | 'shellToolFinished'
    | 'shellToolStarted'
    | 'turnFailed'
    | 'turnFinished'
    | 'turnStarted'
>;

export interface ChatLifecycleEvent {
    phase: ChatLifecyclePhase;
    agentSessionId?: string;
    agentTurnId?: string;
    agentToolUseId?: string;
    agentFailure?: AgentLifecycleSignal['agentFailure'];
    /**
     * `turnStarted` of a turn this session started from a message: the digest of that message's exact text (see
     * `chatTextDigest`), which Agent delegation matches against its task pointer.
     */
    agentPromptDigest?: string;
    /**
     * `turnFinished` of a completed turn that wrote an answer, when the provider has no native completion record
     * (Claude Code): the digest of the turn's final assistant message.
     */
    agentResponseDigest?: string;
    agentBackgroundWork?: true;
    agentBackgroundDrainReported?: true;
    /**
     * The directory Claude Code moved itself to with `EnterWorktree` or `ExitWorktree`. An unproven claim: Server Core
     * validates it against the owning Project's worktree topology. Never the hook `cwd`, which a Bash `cd` also moves.
     */
    agentCwd?: string;
    worktreeCreateIntent?: true;
    /**
     * See `AgentLifecycleSignal.worktreeCreatePath`.
     */
    worktreeCreatePath?: string;
}

/**
 * Closed reasons a provider process ended. Each one maps to a Chat failure or an orderly stop.
 */
export type ChatProcessEnd =
    | { reason: 'closed' }
    | { reason: 'spawnFailed'; code?: string }
    | { reason: 'exited'; exitCode: number | null; signal: NodeJS.Signals | null }
    | { reason: 'frameTooLarge' }
    | { reason: 'writeFailed' };
