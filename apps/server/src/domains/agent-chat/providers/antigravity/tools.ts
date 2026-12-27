import type { AgentChatPlan } from '@caxri/protocol';
import { MAX_AGENT_CHAT_PLAN_STEPS } from '@caxri/protocol';

import { clip, isRecord, stringField } from '../../chat-items';
import type { AcpToolCall, AcpToolPresentation } from '../acp/items';
import { acpContentText, acpToolSubject } from '../acp/items';

/**
 * Antigravity's tool-call translation over ACP (`agy acp`): tool name normalization (`view_file`, `run_command`,
 * `call_mcp_tool`, `mcp_*`, Swarm tools), non-zero exit-code failure detection, `update_steps` checklist projection,
 * background task detection, and forwarded child tool call filtering.
 */

const ANTIGRAVITY_TOOL_NAMES: Readonly<Record<string, string>> = {
    view_file: 'Read',
    read_file: 'Read',
    write_to_file: 'Write',
    write_file: 'Write',
    create_file: 'Write',
    replace_file_content: 'Edit',
    multi_replace_file_content: 'Edit',
    edit_file: 'Edit',
    list_dir: 'LS',
    run_command: 'Bash',
    grep_search: 'Grep',
    find_by_name: 'Glob',
    command_status: 'BashOutput',
    search_web: 'WebSearch',
    read_url_content: 'WebFetch',
    ask_question: 'AskUserQuestion',
    exit_plan_mode: 'ExitPlanMode',
    generate_image: 'ImageGeneration',
    manage_task: 'Task',
    invoke_subagent: 'Agent',
    start_subagent: 'Agent',
    define_subagent: 'Agent',
    manage_subagents: 'Agent',
    run_workflow: 'Workflow',
    send_message: 'SendMessage',
    schedule: 'Schedule',
};

/**
 * Antigravity names tool arguments in PascalCase (`CommandLine`, `AbsolutePath`, `SearchDirectory`). `toolSummary` and
 * `toolAction` sit last as concise fallbacks when no specific target field is present.
 */
const ANTIGRAVITY_SUBJECT_FIELDS = [
    'CommandLine',
    'AbsolutePath',
    'TargetFile',
    'Path',
    'DirectoryPath',
    'SearchDirectory',
    'SearchPath',
    'Pattern',
    'Query',
    'Url',
    'Role',
    'TaskId',
    'Action',
    'ScriptPath',
    'Description',
    'toolSummary',
    'toolAction',
] as const;

const ANTIGRAVITY_CHILD_TOOL_CALL_ID =
    /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):.+$/iu;

/**
 * Since `agy` 1.5.21, `agy acp` forwards subagent and workflow worker tool calls onto the root ACP session using a
 * `<child-conversation-uuid>:<call-id>` prefix, and omits them on `session/load`. Caxri projects subagents and Swarm
 * workers into `snapshot.tasks` separately, so forwarded child tool calls are ignored in the parent timeline.
 * Precedent: Paseo `antigravity-provider`, T3 Code `AntigravityProtocol.ts`, Orca `antigravity-child-sessions.ts`.
 */
export function isAntigravityChildToolCallId(
    toolCallId: string,
    sessionId: string | undefined,
): boolean {
    const match = ANTIGRAVITY_CHILD_TOOL_CALL_ID.exec(toolCallId);
    if (!match?.[1]) return false;
    return !sessionId || match[1].toLowerCase() !== sessionId.toLowerCase();
}

const UPDATE_STEPS_TITLE = /^(?:run|running)\s+update_steps$/iu;

function mapAntigravityStep(title: string, rawStatus: string): AgentChatPlan['steps'][number] {
    switch (rawStatus) {
        case 'done':
        case 'completed': {
            return { step: clip(title, 1_000), status: 'completed' };
        }
        case 'in_progress': {
            return { step: clip(title, 1_000), status: 'inProgress' };
        }
        case 'skipped': {
            return { step: clip(title, 1_000), status: 'skipped' };
        }
        case 'failed': {
            return { step: clip(title, 1_000), status: 'failed' };
        }
        default: {
            return { step: clip(title, 1_000), status: 'pending' };
        }
    }
}

/**
 * Whether a tool call is Antigravity's `update_steps` checklist tool, which `agy acp` uses instead of emitting ACP
 * `sessionUpdate: 'plan'` frames. Precedent: T3 Code `AntigravityProtocol.ts`, Paseo `tool-calls.ts`, Synara
 * `AntigravityAcpSupport.ts`.
 */
export function antigravityToolCallPlan(
    call: AcpToolCall,
    turnId: string | undefined,
): { handled: true; plan?: AgentChatPlan } | undefined {
    const isUpdateSteps =
        call.toolName === 'update_steps' || UPDATE_STEPS_TITLE.test(call.title.trim());
    if (!isUpdateSteps) return undefined;
    const rawSteps = Array.isArray(call.rawInput.steps)
        ? call.rawInput.steps
        : Array.isArray(call.rawInput.Steps)
          ? call.rawInput.Steps
          : undefined;
    if (!rawSteps) return { handled: true };
    const steps: AgentChatPlan['steps'] = [];
    for (const entry of rawSteps.slice(0, MAX_AGENT_CHAT_PLAN_STEPS)) {
        if (!isRecord(entry)) continue;
        const title = stringField(entry.title) ?? stringField(entry.Title);
        if (!title) continue;
        const rawStatus = (stringField(entry.status) ?? stringField(entry.Status) ?? '')
            .trim()
            .toLowerCase();
        steps.push(mapAntigravityStep(title, rawStatus));
    }
    return {
        handled: true,
        plan: { turnId: clip(turnId ?? '', 200), steps },
    };
}

const ANTIGRAVITY_EXITED_WITH_CODE = /^\s*Command exited with code (-?\d+)\b/mu;

/**
 * Fallback shell output from Antigravity's `rawOutput` (`combinedOutput`, `combined_output`, `output`) when ACP
 * `content` carries no text blocks.
 */
export function antigravityCommandOutput(call: AcpToolCall): string | undefined {
    if (typeof call.rawOutput === 'string' && call.rawOutput.length > 0) return call.rawOutput;
    if (!isRecord(call.rawOutput)) return undefined;
    return (
        stringField(call.rawOutput.combinedOutput) ??
        stringField(call.rawOutput.combined_output) ??
        stringField(call.rawOutput.output)
    );
}

/**
 * Extracts a numeric shell exit code from `agy acp`'s `run_command` output. `agy` reports `status: 'completed'` even
 * when a command exits non-zero, placing the exit code in `rawOutput` or the leading output line. Precedent: T3 Code
 * `AntigravityProtocol.ts`, Orca `antigravity-dialect.ts`, Synara `AntigravityAcpSupport.ts`.
 */
export function antigravityCommandExitCode(call: AcpToolCall): number | undefined {
    if (isRecord(call.rawOutput)) {
        const direct = call.rawOutput.exitCode ?? call.rawOutput.exit_code;
        if (typeof direct === 'number' && Number.isSafeInteger(direct)) return direct;
    }
    const text = antigravityCommandOutput(call) ?? acpContentText(call.content);
    const match = text ? ANTIGRAVITY_EXITED_WITH_CODE.exec(text) : null;
    if (!match?.[1]) return undefined;
    const parsed = Number(match[1]);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/**
 * Maps an Antigravity tool identifier (`run_command`, `view_file`, `mcp_<server>_<tool>`, ...) to the shared Chat tool
 * name.
 */
export function antigravityToolName(rawName: string): string {
    const known = ANTIGRAVITY_TOOL_NAMES[rawName];
    if (known) return known;
    if (!rawName.startsWith('mcp__')) {
        const mcpMatch = /^mcp_([^_]+)_(.+)$/u.exec(rawName);
        if (mcpMatch?.[1] && mcpMatch[2]) return `mcp__${mcpMatch[1]}__${mcpMatch[2]}`;
    }
    return rawName;
}

function swarmPresentation(call: AcpToolCall): { name: string; subject?: string } | undefined {
    switch (call.toolName) {
        case 'swarm': {
            const action = stringField(call.rawInput.action);
            const target = stringField(call.rawInput.name);
            const title = stringField(call.rawInput.title);
            const subject = [action, target ? `@${target}` : undefined, title]
                .filter(Boolean)
                .join(' ');
            return { name: 'Swarm', ...(subject && { subject: clip(subject, 1_000) }) };
        }
        case 'post_message': {
            const channel =
                stringField(call.rawInput.channel) ??
                stringField(call.rawInput.to) ??
                stringField(call.rawInput.toolSummary);
            return { name: 'SwarmMessage', ...(channel && { subject: clip(channel, 1_000) }) };
        }
        case 'read_board': {
            const channel =
                stringField(call.rawInput.channel) ?? stringField(call.rawInput.toolSummary);
            return { name: 'SwarmBoard', ...(channel && { subject: clip(channel, 1_000) }) };
        }
        case 'swarm_wait': {
            const summary = stringField(call.rawInput.toolSummary);
            return { name: 'SwarmWait', ...(summary && { subject: clip(summary, 1_000) }) };
        }
        default: {
            return undefined;
        }
    }
}

/**
 * Placeholder `agy` emits when `run_command` exceeds `WaitMsBeforeAsync` and moves into its own background task
 * manager: the original tool call never updates again and completion arrives later as an internal system message.
 * Anchored after optional leading timestamp/hook banners so quoted text in command stdout cannot trigger it.
 */
const BACKGROUND_TASK_NOTICE =
    /^(?:(?:Created|Completed) At:[^\n]*\n)*(?:A pre-tool hook changed the arguments of this tool call before it ran\.[^\n]*\n\r?\n)?Tool is running as a background task with task id:\s*(?:([A-Z0-9][A-Z0-9-]{0,127})\/)?(task-\d{1,12})(?=\s|$)/iu;

function matchBackgroundTaskNotice(text: string, sessionId?: string): string | undefined {
    const match = BACKGROUND_TASK_NOTICE.exec(text.trimStart());
    if (!match?.[2]) return undefined;
    if (sessionId && match[1] && match[1].toLowerCase() !== sessionId.toLowerCase())
        return undefined;
    return match[1] ? `${match[1]}/${match[2]}` : match[2];
}

/**
 * Extracts the task id (`<conversationId>/task-<N>` or `task-<N>`) from a background-task placeholder at the start of
 * `call`'s content or `rawOutput`, rejecting foreign conversation prefixes when `sessionId` is known.
 */
export function antigravityBackgroundTaskId(
    call: AcpToolCall,
    sessionId?: string,
): string | undefined {
    const fromContent = matchBackgroundTaskNotice(acpContentText(call.content), sessionId);
    if (fromContent) return fromContent;
    if (typeof call.rawOutput === 'string') {
        const fromString = matchBackgroundTaskNotice(call.rawOutput, sessionId);
        if (fromString) return fromString;
    }
    if (isRecord(call.rawOutput)) {
        for (const value of Object.values(call.rawOutput)) {
            if (typeof value !== 'string') continue;
            const fromField = matchBackgroundTaskNotice(value, sessionId);
            if (fromField) return fromField;
        }
    }
    return undefined;
}

/**
 * Whether an `execute` tool call has already moved into `agy`'s asynchronous background task manager and therefore must
 * not hold the current turn open.
 */
export function isAntigravityBackgroundTaskCall(call: AcpToolCall, sessionId?: string): boolean {
    return antigravityBackgroundTaskId(call, sessionId) !== undefined;
}

/**
 * `agy` terminates a background `run_command` killed via `manage_task(Action: "kill")` with the same failed ACP update
 * shape as a user cancellation (`status: 'failed'`, `exit_code: -1`, and this leading line). Precedent: Orca
 * `antigravity-task-kill.ts`.
 */
const COMMAND_TERMINATED_NOTICE = 'Command was terminated by signal or canceled.';

/**
 * Whether `call` is an Antigravity `manage_task` invocation asking to kill a background task.
 */
export function isAntigravityManageTaskKill(call: AcpToolCall): boolean {
    return (
        call.toolName === 'manage_task' &&
        stringField(call.rawInput.Action)?.trim().toLowerCase() === 'kill'
    );
}

/**
 * Whether a failed `run_command` ACP update carries `agy`'s signal/cancel termination signature.
 */
export function isAntigravityCommandCanceledTermination(
    call: AcpToolCall,
    exitCode: number | undefined,
): boolean {
    if (exitCode !== -1 || call.status !== 'failed') return false;
    const output = (antigravityCommandOutput(call) ?? acpContentText(call.content)).trimStart();
    return output.startsWith(COMMAND_TERMINATED_NOTICE);
}

export const antigravityToolPresentation: AcpToolPresentation = {
    nameAndSubject: (call) => {
        if (call.toolName === 'call_mcp_tool') {
            const server = stringField(call.rawInput.ServerName);
            const tool = stringField(call.rawInput.ToolName);
            if (server && tool) {
                const nestedArguments = isRecord(call.rawInput.Arguments)
                    ? call.rawInput.Arguments
                    : undefined;
                const subject =
                    (nestedArguments && acpToolSubject(nestedArguments)) ??
                    acpToolSubject(call.rawInput, ANTIGRAVITY_SUBJECT_FIELDS);
                return {
                    name: `mcp__${server}__${tool}`,
                    ...(subject && { subject }),
                };
            }
        }
        const swarm = swarmPresentation(call);
        if (swarm) return swarm;
        if (call.toolName === 'send_message') {
            const recipient = stringField(call.rawInput.Recipient)?.trim();
            const rawMessage = stringField(call.rawInput.Message);
            const firstLine = rawMessage?.split(/\r?\n/u, 1)[0]?.replaceAll(/\s+/gu, ' ').trim();
            const joined = [recipient ? `to ${recipient}` : undefined, firstLine]
                .filter(Boolean)
                .join(': ');
            const summary = joined ? clip(joined, 80) : undefined;
            return { name: 'SendMessage', ...(summary && { subject: summary }) };
        }
        const subject = acpToolSubject(call.rawInput, ANTIGRAVITY_SUBJECT_FIELDS);
        const name =
            (call.toolName ? antigravityToolName(call.toolName) : undefined) ??
            (call.title || call.kind);
        return { name, ...(subject && { subject }) };
    },
    /**
     * Antigravity titles a shell call with the command itself; the raw input carries it as `CommandLine`.
     */
    shellCommand: (call) => stringField(call.rawInput.CommandLine) ?? call.title,
    /**
     * A declined command goes back to `in_progress` and the turn ends without it, so only the Chat's own record of the
     * user's answer marks it declined.
     */
    isRejected: () => false,
    commandExitCode: antigravityCommandExitCode,
    commandOutput: antigravityCommandOutput,
};
