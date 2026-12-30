import { z } from 'zod';

import { identifierSchema } from '../domain/identifiers.js';
import { sessionRenameTitleSchema } from '../domain/session.js';
import type { MethodSpec } from '../transport/method-spec.js';
import { commandPolicy } from '../transport/method-spec.js';
import { principalSchema } from '../transport/principal.js';
import {
    MAX_DELEGATION_TRANSCRIPT_ROW_TEXT,
    MAX_DELEGATION_TRANSCRIPT_ROWS,
} from './delegation/agent-delegation-transcript.js';

const sessionTargetSchema = z.strictObject({ sessionId: identifierSchema });
const sessionResultSchema = z.strictObject({ sessionId: identifierSchema });

/**
 * Longest message one relay carries; well under a Chat message's own bound, leaving room for the source line.
 */
export const MAX_AGENT_SESSION_SEND_TEXT_LENGTH = 32_000;

const agentSessionSendTextSchema = z
    .string()
    .max(MAX_AGENT_SESSION_SEND_TEXT_LENGTH)
    .refine((text) => text.trim().length > 0, 'Message text must not be empty');

/**
 * `delivery` names the target surface: `chat` went through the Chat composer's Enter path, `terminal` was submitted to
 * a Terminal Agent's prompt.
 */
const agentSessionSendResultSchema = z.strictObject({
    sessionId: identifierSchema,
    terminalId: identifierSchema,
    delivery: z.enum(['chat', 'terminal']),
});

/**
 * The relayed message as the target Agent reads it: a source line naming the Session that relayed it on the user's
 * behalf, then the text verbatim, so neither the Agent nor the user mistakes it for something typed there.
 */
export function relayedSessionMessage(sourceTitle: string | undefined, text: string): string {
    const source = sourceTitle?.trim() ? `Session "${sourceTitle.trim()}"` : 'another Session';
    return `[Caxri] Relayed from ${source} at the user's request:\n\n${text}`;
}

const RELAYED_PREFIX =
    /^\[Caxri\] Relayed from (?:Session "([^\n]*)"|another Session) at the user's request:\n\n/u;

/**
 * Reads a message {@link relayedSessionMessage} built back into the source Session's title (absent for "another
 * Session") and the original text, so the Chat can draw the source quietly instead of the protocol line. `undefined`
 * for any other message. This stays beside the builder as the single owner of the format.
 */
export function parseRelayedSessionMessage(
    message: string,
): { sourceTitle?: string; text: string } | undefined {
    const match = RELAYED_PREFIX.exec(message);
    if (!match) return undefined;
    const text = message.slice(match[0].length);
    // The title group does not take part when the message came from "another Session".
    const sourceTitle = match[1] as string | undefined;
    return sourceTitle === undefined ? { text } : { sourceTitle, text };
}

/**
 * Why the creating Session's discussion cannot be read, as a closed set the reader acts on:
 *
 * - `not_chat`: the creating Session's Agent runs in a Terminal, whose output is not a typed conversation.
 * - `projection_lost`: its Chat is not loaded in this Server Core and no readable persisted conversation is bound to it
 *   (or its binding changed mid-read). The read never starts that Agent to rebuild it.
 * - `cursor_invalid`: `after` came from another Session, another read source (live vs persisted), an expired persisted
 *   snapshot, or an earlier version of the conversation; read again without it.
 */
const agentSessionTranscriptUnavailableSchema = z.enum([
    'not_chat',
    'projection_lost',
    'cursor_invalid',
]);
type AgentSessionTranscriptUnavailable = z.infer<typeof agentSessionTranscriptUnavailableSchema>;

/**
 * One message of the creating Session's discussion: what the user wrote (`user`) or what its Agent answered (`agent`).
 * Commands, reasoning, and file changes are left out; the reader wants the discussion, and the Agent's messages already
 * report what those steps found. Text is clipped to `MAX_DELEGATION_TRANSCRIPT_ROW_TEXT`, keeping its head.
 */
const agentSessionTranscriptRowSchema = z.strictObject({
    id: z.string().min(1).max(200),
    role: z.enum(['user', 'agent']),
    text: z.string().max(MAX_DELEGATION_TRANSCRIPT_ROW_TEXT * 2),
    /**
     * True while the Agent is still writing this message; a later read returns it again in full.
     */
    streaming: z.literal(true).optional(),
    truncated: z.literal(true).optional(),
});
export type AgentSessionTranscriptRow = z.infer<typeof agentSessionTranscriptRowSchema>;

/**
 * A page of the creating Session's discussion, oldest first, from the earliest message its Chat or bounded persisted
 * snapshot holds.
 *
 * - `next` resumes after this page's rows; pass it as `after` to read only newer rows. A message still being written and
 *   every row after it are returned again by the next read.
 * - `hasMore` is true when rows beyond this page already exist; read on with `next` now.
 * - `historyTruncated` is true when the read fell back to a bounded persisted snapshot whose earliest messages were
 *   omitted to stay within the read budget.
 */
export type AgentSessionTranscript =
    | {
          status: 'available';
          sessionId: string;
          title?: string;
          rows: AgentSessionTranscriptRow[];
          hasMore: boolean;
          historyTruncated?: true;
          next?: string;
      }
    | { status: 'unavailable'; reason: AgentSessionTranscriptUnavailable };

/**
 * Annotated rather than inferred, like the delegation transcript, so the method registry's inferred type stays within
 * the compiler's serialization limit.
 */
const agentSessionTranscriptSchema: z.ZodType<AgentSessionTranscript> = z.discriminatedUnion(
    'status',
    [
        z.strictObject({
            status: z.literal('available'),
            sessionId: identifierSchema,
            title: z.string().max(1_000).optional(),
            rows: z.array(agentSessionTranscriptRowSchema).max(MAX_DELEGATION_TRANSCRIPT_ROWS),
            hasMore: z.boolean(),
            historyTruncated: z.literal(true).optional(),
            next: z.string().min(1).max(512).optional(),
        }),
        z.strictObject({
            status: z.literal('unavailable'),
            reason: agentSessionTranscriptUnavailableSchema,
        }),
    ],
);

const agentSessionTranscriptParametersSchema = sessionTargetSchema.extend({
    /**
     * The `next` of the previous page; rows after it are returned.
     */
    after: z.string().min(1).max(512).optional(),
});

/**
 * One management step on a Session. `rename` stays scoped to Sessions the caller's own Session created; `archive` and
 * `unarchive` run the sidebar's reversible operations on any other visible Session in a top-level Project (restore puts
 * the Session back at the top of its Project, where the user sees it again).
 */
const agentSessionOperationSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('rename'), title: sessionRenameTitleSchema }),
    z.strictObject({ action: z.literal('archive') }),
    z.strictObject({ action: z.literal('unarchive') }),
]);

/**
 * Lets an Agent rename Sessions its own Session created through `agent delegate create --new-session`, and archive or
 * restore any other visible Session in a top-level Project (the caller's own Session is refused with `VALIDATION`, and
 * hidden, nested, or missing Sessions are `NOT_FOUND`). Caxri Bot stays held to the Sessions it still owns, so a
 * Session the user took back or handed over stays out of reach.
 */
export const agentSessionMethods = {
    'agent.session.rename': {
        ...commandPolicy('server', 'control', ['agents.delegate']),
        params: sessionTargetSchema.extend({ title: sessionRenameTitleSchema }),
        result: sessionResultSchema,
    },
    'agent.session.archive': {
        ...commandPolicy('server', 'control', ['agents.delegate']),
        params: sessionTargetSchema,
        result: sessionResultSchema,
    },
    'agent.session.unarchive': {
        ...commandPolicy('server', 'control', ['agents.delegate']),
        params: sessionTargetSchema,
        result: sessionResultSchema,
    },
    /**
     * Relays a message the user asked the caller to pass on into another of the user's Sessions, delivered exactly as
     * if the user typed it into that Session's Agent and pressed Enter: an idle Agent starts a turn with it, a running
     * Chat takes it in after its current tool call. Unlike the rename family this reaches every visible Session, not
     * only the ones the caller created, so the user never has to copy text between Sessions by hand.
     */
    'agent.session.send': {
        ...commandPolicy('server', 'control', ['agents.delegate']),
        params: sessionTargetSchema.extend({ text: agentSessionSendTextSchema }),
        result: agentSessionSendResultSchema,
    },
    /**
     * Reads the discussion of the Session that created the caller's Session, a page at a time, so an Agent whose task
     * brief is unclear can check what the user and the creating Agent said instead of guessing. Only that one Session
     * is readable; every other Session, including the caller's own, is `NOT_FOUND`. See `AgentSessionTranscript`.
     */
    'agent.session.transcript': {
        ...commandPolicy('server', 'read', ['agents.delegate']),
        params: agentSessionTranscriptParametersSchema,
        result: agentSessionTranscriptSchema,
    },
} as const satisfies Record<string, MethodSpec>;

/**
 * Core resolves the caller's Terminal from its authenticated Endpoint; the caller never names its own Session.
 */
export const agentSessionInternalMethods = {
    'agent.session.manageInternal': {
        ...commandPolicy('server', 'control'),
        params: z.strictObject({
            principal: principalSchema,
            callerTerminalId: identifierSchema,
            sessionId: identifierSchema,
            operation: agentSessionOperationSchema,
        }),
        result: sessionResultSchema,
    },
    'agent.session.sendInternal': {
        ...commandPolicy('server', 'control'),
        params: z.strictObject({
            principal: principalSchema,
            callerTerminalId: identifierSchema,
            sessionId: identifierSchema,
            text: agentSessionSendTextSchema,
        }),
        result: agentSessionSendResultSchema,
    },
    'agent.session.transcriptInternal': {
        ...commandPolicy('server', 'read'),
        params: agentSessionTranscriptParametersSchema.extend({
            principal: principalSchema,
            callerTerminalId: identifierSchema,
        }),
        result: agentSessionTranscriptSchema,
    },
} as const satisfies Record<string, MethodSpec>;

export type AgentSessionOperation = z.infer<typeof agentSessionOperationSchema>;
