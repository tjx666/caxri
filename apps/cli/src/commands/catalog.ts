import { agentProviderIds, CaxriError } from '@caxri/protocol';

import { booleanFlag } from './boolean-flag';
import { BOT_COMMANDS } from './bot';
import {
    DELEGATION_ACCESS_COMMANDS,
    DELEGATION_COMMANDS,
    DELEGATION_IMPORT_COMMAND,
} from './delegation';
import { DEVICE_COMMANDS } from './device';
import { HOST_COMMANDS } from './host';
import { HTML_COMMANDS } from './html/commands';
import {
    agentGrant,
    agentMessage,
    desktopTarget,
    dispatchTarget,
    dispatchWait,
    endpointReference,
    eventRecovery,
    logQuery,
    settingPatch,
    terminalSend,
} from './parameters';
import { RECORD_COMMANDS } from './records';
import { rejectOptions } from './reject-options';
import { REQUEST_COMMAND } from './request';
import { SECRET_COMMANDS } from './secret';
import { SKILL_COMMANDS } from './skills';
import type { CliCommandDefinition } from './types';

export {
    CLI_GROUPS,
    type CliCommandDefinition,
    describeCliCommand,
    type RemoteCommandDefinition,
} from './types';

export const CLI_COMMANDS = [
    ...DELEGATION_COMMANDS,
    ...BOT_COMMANDS,
    ...DELEGATION_ACCESS_COMMANDS,
    DELEGATION_IMPORT_COMMAND,
    REQUEST_COMMAND,
    {
        kind: 'local',
        path: ['capabilities'],
        summary: 'Print local command and schema introspection without requiring a running Server.',
        parseParams: rejectOptions,
    },
    {
        kind: 'local',
        path: ['agent-context'],
        summary: 'Print local automation and protocol context without requiring a running Server.',
        parseParams: rejectOptions,
    },
    {
        kind: 'local',
        path: ['status'],
        summary: 'Connect to the selected Server and print principal-safe status.',
        parseParams: rejectOptions,
    },
    {
        kind: 'remote',
        path: ['open'],
        method: 'desktop.openPath',
        summary: 'Open one added Project file or directory in Caxri Desktop.',
        usage: '<path> [--session <session-id>] [--no-launch]',
        confirmation: 'Open this Project path in Caxri Desktop?',
        parseParams: (tokens) => desktopTarget(tokens, { launchByDefault: true }),
    },
    {
        kind: 'remote',
        path: ['reveal'],
        method: 'files.reveal',
        summary: 'Reveal one added Project path through the authenticated Desktop.',
        usage: '<path> [--session <session-id>] [--launch]',
        confirmation: 'Reveal this Project path in Finder?',
        parseParams: (tokens) => desktopTarget(tokens, { launchByDefault: false }),
    },
    ...SKILL_COMMANDS,
    {
        kind: 'remote',
        path: ['agent', 'list'],
        method: 'agent.list',
        summary: 'List online Agent Endpoints visible to this principal.',
        parseParams: rejectOptions,
        quietKey: 'agents',
        quietIdKey: 'ref',
    },
    {
        kind: 'remote',
        path: ['agent', 'grants'],
        method: 'agent.grants',
        summary: 'List grants for one exact Agent Endpoint generation.',
        usage: '<host-id>:<endpoint-id>:<generation>',
        parseParams: (tokens) => {
            if (tokens.length !== 1)
                throw new CaxriError('VALIDATION', 'agent grants requires one Endpoint ref');
            return { endpoint: endpointReference(tokens[0]) };
        },
        quietKey: 'grants',
    },
    {
        kind: 'remote',
        path: ['agent', 'grant'],
        method: 'agent.grant',
        summary: 'Grant a bounded policy to one Agent Endpoint generation.',
        usage: '<host-id>:<endpoint-id>:<generation> <policy> [--ttl-ms <milliseconds>]',
        confirmation: 'Grant this policy to the selected Agent Endpoint generation?',
        parseParams: agentGrant,
    },
    {
        kind: 'remote',
        path: ['agent', 'revoke'],
        method: 'agent.revoke',
        summary: 'Revoke one generation-scoped Agent grant.',
        usage: '<host-id>:<endpoint-id>:<generation> <grant-id>',
        confirmation: 'Revoke this Agent Endpoint grant?',
        parseParams: (tokens) => {
            if (tokens.length !== 2)
                throw new CaxriError(
                    'VALIDATION',
                    'agent revoke requires an Endpoint ref and grant ID',
                );
            return { endpoint: endpointReference(tokens[0]), grantId: tokens[1] };
        },
    },
    {
        kind: 'remote',
        path: ['agent', 'dispatch', 'start'],
        method: 'agent.dispatch.start',
        quietIdKey: 'dispatchId',
        summary: 'Start one fresh Agent conversation in an exact Project Session.',
        usage: `--project <project-id> --session <session-id> --provider <${agentProviderIds.join('|')}>`,
        confirmation: 'Start this Agent dispatch?',
        parseParams: (tokens) => dispatchTarget(tokens, false),
    },
    {
        kind: 'remote',
        path: ['agent', 'dispatch', 'resume'],
        method: 'agent.dispatch.resume',
        quietIdKey: 'dispatchId',
        summary: 'Resume one exactly bound Provider conversation in its Terminal.',
        usage: '--project <project-id> --session <session-id> --terminal <terminal-id> --provider-session <id>',
        confirmation: 'Resume this exact Agent dispatch target?',
        parseParams: (tokens) => dispatchTarget(tokens, true),
    },
    {
        kind: 'remote',
        path: ['agent', 'dispatch', 'status'],
        method: 'agent.dispatch.status',
        quietIdKey: 'dispatchId',
        summary: 'Read one durable Agent dispatch receipt.',
        usage: '<dispatch-id>',
        parseParams: (tokens) => {
            if (tokens.length !== 1)
                throw new CaxriError(
                    'VALIDATION',
                    'agent dispatch status requires one dispatch ID',
                );
            return { dispatchId: tokens[0] };
        },
    },
    {
        kind: 'remote',
        path: ['agent', 'dispatch', 'wait'],
        method: 'agent.dispatch.wait',
        summary: 'Wait for a typed lifecycle change to one durable Agent dispatch.',
        usage: '<dispatch-id> [--after-revision <revision>] [--timeout <milliseconds>]',
        parseParams: dispatchWait,
    },
    {
        kind: 'remote',
        path: ['agent', 'control', 'interrupt'],
        method: 'agent.control.interrupt',
        summary: 'Interrupt one exact active Agent Endpoint generation.',
        usage: '<host-id>:<endpoint-id>:<generation>',
        confirmation: 'Interrupt this exact Agent generation?',
        parseParams: (tokens) => {
            if (tokens.length !== 1)
                throw new CaxriError(
                    'VALIDATION',
                    'agent control interrupt requires one Endpoint ref',
                );
            return { endpoint: endpointReference(tokens[0]) };
        },
    },
    {
        kind: 'remote',
        path: ['agent', 'control', 'stop'],
        method: 'agent.control.stop',
        summary: 'Stop one exact active Agent Endpoint generation.',
        usage: '<host-id>:<endpoint-id>:<generation>',
        confirmation: 'Stop this exact Agent generation?',
        parseParams: (tokens) => {
            if (tokens.length !== 1)
                throw new CaxriError('VALIDATION', 'agent control stop requires one Endpoint ref');
            return { endpoint: endpointReference(tokens[0]) };
        },
    },
    {
        kind: 'remote',
        path: ['agent', 'message', 'send'],
        method: 'agent.message.send',
        quietIdKey: 'messageId',
        summary: 'Send bounded inert text to one exact peer Agent generation.',
        usage: '--to <host-id>:<endpoint-id>:<generation> --body <text> [--ttl-ms <milliseconds>] [--wake]',
        parseParams: (tokens) => agentMessage(tokens, false),
        requiresAgentEndpoint: true,
    },
    {
        kind: 'remote',
        path: ['agent', 'message', 'wait'],
        method: 'agent.message.wait',
        summary: 'Wait for one FIFO peer message without treating it as terminal input.',
        usage: '[--timeout <milliseconds>]',
        parseParams: rejectOptions,
        requiresAgentEndpoint: true,
    },
    {
        kind: 'remote',
        path: ['agent', 'message', 'check'],
        method: 'agent.message.check',
        summary: 'Check once for a FIFO peer message without waiting.',
        parseParams: rejectOptions,
        requiresAgentEndpoint: true,
    },
    {
        kind: 'remote',
        path: ['agent', 'message', 'reply'],
        method: 'agent.message.reply',
        quietIdKey: 'messageId',
        summary: 'Reply to one delivered peer message and its exact sender generation.',
        usage: '--to <host-id>:<endpoint-id>:<generation> --reply-to <message-id> --body <text> [--ttl-ms <milliseconds>]',
        parseParams: (tokens) => agentMessage(tokens, true),
        requiresAgentEndpoint: true,
    },
    {
        kind: 'remote',
        path: ['agent', 'message', 'receipt'],
        method: 'agent.message.receipt',
        quietIdKey: 'messageId',
        summary: 'Read body-free delivery status for one sent peer message.',
        usage: '<message-id>',
        parseParams: (tokens) => {
            if (tokens.length !== 1)
                throw new CaxriError('VALIDATION', 'agent message receipt requires one message ID');
            return { messageId: tokens[0] };
        },
        requiresAgentEndpoint: true,
    },
    {
        kind: 'remote',
        path: ['agent', 'message', 'policy'],
        method: 'agent.message.policy.get',
        summary: 'Show this Agent generation inbound message policy.',
        parseParams: rejectOptions,
        requiresAgentEndpoint: true,
    },
    {
        kind: 'remote',
        path: ['agent', 'message', 'policy-set'],
        method: 'agent.message.policy.set',
        summary: 'Set this Agent generation inbound message policy.',
        usage: '<auto|accept|hold|refuse> [--hold-until-endpoint]',
        parseParams: (tokens) => {
            const policy = tokens[0];
            if (!policy)
                throw new CaxriError('VALIDATION', 'agent message policy-set requires a policy');
            const rest = tokens.slice(1);
            if (rest.length > 1 || (rest.length === 1 && rest[0] !== '--hold-until-endpoint'))
                throw new CaxriError('VALIDATION', `Unknown option: ${rest[0]}`);
            return {
                policy,
                heldRetention: rest[0] === '--hold-until-endpoint' ? 'endpoint' : 'approval-window',
            };
        },
        requiresAgentEndpoint: true,
    },
    ...HOST_COMMANDS,
    {
        kind: 'remote',
        path: ['desktop', 'status'],
        method: 'desktop.status',
        summary: 'Show whether a Desktop capability lease is available.',
        parseParams: rejectOptions,
    },
    {
        kind: 'remote',
        path: ['desktop', 'focus'],
        method: 'desktop.focus',
        summary: 'Focus the current Desktop, optionally launching it first.',
        usage: '[--launch]',
        parseParams: (tokens) => booleanFlag(tokens, '--launch', 'launchIfNeeded'),
    },
    ...RECORD_COMMANDS,
    ...SECRET_COMMANDS,
    ...HTML_COMMANDS,
    ...DEVICE_COMMANDS,
    {
        kind: 'remote',
        path: ['terminal', 'send'],
        method: 'terminal.send',
        quietIdKey: 'terminalId',
        summary: 'Send bounded human input to a live Terminal; this is not a Peer Message.',
        usage: '--terminal <terminal-id> --text <text> [--enter]',
        confirmation: 'Send this human input to the selected Terminal?',
        parseParams: terminalSend,
        requiresHumanOwner: true,
    },
    {
        kind: 'remote',
        path: ['settings', 'get'],
        method: 'settings.inspect',
        summary: 'Show the allowlisted shared Settings projection.',
        parseParams: rejectOptions,
    },
    {
        kind: 'remote',
        path: ['settings', 'validate'],
        method: 'settings.patch',
        summary: 'Validate a field-bounded Settings patch without writing it.',
        usage: '--set <key=value> [--set <key=value> ...]',
        mutates: () => false,
        parseParams: (tokens) => settingPatch(tokens, true),
    },
    {
        kind: 'remote',
        path: ['settings', 'patch'],
        method: 'settings.patch',
        summary: 'Atomically apply a field-bounded shared Settings patch.',
        usage: '--set <key=value> [--set <key=value> ...] [--dry-run]',
        confirmation: 'Apply this Settings patch to the selected Caxri profile?',
        mutates: (parameters) =>
            typeof parameters === 'object' &&
            parameters !== null &&
            Reflect.get(parameters, 'dryRun') !== true,
        parseParams: (tokens) => settingPatch(tokens, false),
    },
    {
        kind: 'remote',
        path: ['logs', 'query'],
        method: 'logs.query',
        summary:
            'Query a bounded page of structured log records with correlation context and failure classification (fields secret-redacted).',
        usage: '[--after <cursor>] [--since <ISO-time>] [--process <name>] [--level <level>] [--event <name>] [--correlation-id <id>] [--session-id <id>] [--terminal-id <id>] [--project-id <id>] [--trace-id <id>] [--limit <1-100>]',
        parseParams: logQuery,
        quietKey: 'records',
    },
    {
        kind: 'remote',
        path: ['logs', 'follow'],
        method: 'logs.query',
        summary: 'Follow bounded structured log pages until interrupted.',
        usage: '[query filters]',
        parseParams: logQuery,
        stream: 'logs',
    },
    {
        kind: 'remote',
        path: ['diagnostics', 'snapshot'],
        method: 'diagnostics.snapshot',
        summary: 'Show a content-free diagnostic snapshot.',
        parseParams: rejectOptions,
    },
    {
        kind: 'remote',
        path: ['events', 'watch'],
        method: 'events.query',
        summary: 'Watch bounded recoverable typed events until interrupted.',
        usage: '[--after <cursor>]',
        parseParams: eventRecovery,
        stream: 'events',
    },
] as const satisfies readonly CliCommandDefinition[];

export function findCliCommand(tokens: readonly string[]): CliCommandDefinition | undefined {
    return CLI_COMMANDS.find(
        (command) =>
            command.path.length <= tokens.length &&
            command.path.every((part, index) => tokens[index] === part),
    );
}
