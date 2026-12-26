import type {
    AgentLaunchSettings,
    AgentProvider,
    TerminalRecord,
    UsageLimit,
} from '@caxri/protocol';

import type { AgentEnvironment } from '../../agents';
import type { TerminalManagerOptions } from '../../terminal';

export interface StandingPlanLimitsOptions {
    agentEnvironment: AgentEnvironment;
    environment?: () => Promise<NodeJS.ProcessEnv>;
    resolveExecutable?: TerminalManagerOptions['resolveExecutable'];
    launchSettings(provider: AgentProvider, terminal: TerminalRecord): AgentLaunchSettings;
}

export type PrepareStandingChatLaunch = (
    options: StandingPlanLimitsOptions,
    provider: AgentProvider,
    launch: AgentLaunchSettings,
    cwd: string,
) => Promise<{
    cwd: string;
    executable: string;
    environment: NodeJS.ProcessEnv;
    isRealAgentE2E: boolean;
}>;

export type StandingPlanLimitsReader = (
    options: StandingPlanLimitsOptions,
    terminal: TerminalRecord,
    prepareLaunch: PrepareStandingChatLaunch,
) => Promise<Omit<UsageLimit, 'provider'> | undefined>;
