import { z } from 'zod';

import { agentChatSnapshotSchema } from '../agent/agent-chat-contract.js';
import type { MethodSpec } from '../transport/method-spec.js';
import { commandPolicy, ownerOnlyCommandPolicy } from '../transport/method-spec.js';
import { bootstrapStateSchema } from './bootstrap.js';
import {
    canceledResultSchema,
    permissionAutoAllowStatusSchema,
    sessionRecordSchema,
    sessionReorderParametersSchema,
} from './domain.js';
import { identifierSchema } from './identifiers.js';
import {
    sessionRenameTitleSchema,
    sessionRestorePlacementSchema,
    sessionStateSchema,
} from './session.js';
import { SESSION_MARK_DONE_BATCH_MAX } from './session/session-activity-group.js';
import { airplaneModeStateSchema } from './session/session-airplane-mode.js';
import {
    sessionArchiveWorktreeChoiceSchema,
    sessionArchiveWorktreeConfirmationSchema,
    sessionArchiveWorktreePlanSchema,
} from './session/session-archive-worktree.js';
import {
    sessionQuitStoppedCountResultSchema,
    sessionRestoreQuitStoppedResultSchema,
} from './session/session-quit-restore.js';
import { sessionWorkSummarySchema } from './session/work-summary.js';
import {
    sessionAgentHistoryResultSchema,
    sessionReopenConversationParametersSchema,
    sessionReopenConversationResultSchema,
} from './session-agent-history.js';
import {
    sessionCompactionResultSchema,
    sessionInterruptCompactionResultSchema,
} from './session-compaction.js';
import {
    sessionConversationReferenceParametersSchema,
    sessionConversationReferenceResultSchema,
} from './session-conversation-reference.js';
import {
    sessionImportConversationParametersSchema,
    sessionImportConversationResultSchema,
    sessionSearchParametersSchema,
    sessionSearchPreviewParametersSchema,
    sessionSearchPreviewResultSchema,
    sessionSearchResultSchema,
} from './session-search.js';
import { terminalKindSchema, terminalRecordSchema } from './terminal-record.js';
import { terminalSurfaceSchema } from './terminal-surface.js';
import { windowKeyParameter, windowKeySchema } from './window-presence-contract.js';

const serverWrite = commandPolicy('server', 'write');
const desktopWrite = commandPolicy('desktop', 'write');

/**
 * Bulk Session operations are bounded so one request cannot hold the mutation queue for an unbounded archive.
 */
const sessionIdBatchSchema = z.array(identifierSchema).min(1).max(200);
const sessionIdWrite = {
    ...serverWrite,
    params: z.object({ sessionId: identifierSchema }),
    result: sessionRecordSchema,
};
/**
 * A Session operation that also moves the requesting window's active Session.
 */
const windowSessionParameters = z.object({ sessionId: identifierSchema, ...windowKeyParameter });
/**
 * The Session a window asked to open, plus the window that owns it when the request was redirected. A Session is an
 * Open Session of at most one window, so asking another window to select it leaves the requester unchanged and
 * activates it in the owner, which `ownerWindowKey` names so Desktop Main can raise that window.
 */
const windowSessionResultSchema = sessionRecordSchema.extend({
    ownerWindowKey: windowKeySchema.optional(),
});
const sessionAttentionReadResult = z.object({
    acknowledged: z.boolean(),
    sessionId: identifierSchema,
    attentionGeneration: z.number().int().nonnegative(),
    hasUnread: z.boolean(),
});
const sessionAttentionDoneResult = z.object({
    resolved: z.boolean(),
    sessionId: identifierSchema,
    attentionGeneration: z.number().int().nonnegative(),
    hasPendingAttention: z.boolean(),
});
const sessionMarkDoneEntry = z.object({
    sessionId: identifierSchema,
    attentionGeneration: z.number().int().nonnegative(),
});
export const sessionMethods = {
    'session.compactWarm': {
        ...commandPolicy('server', 'control'),
        params: z.object({}),
        result: sessionCompactionResultSchema,
    },
    /**
     * Interrupts every running Agent turn, then runs `session.compactWarm`; nothing is stopped and interrupted Agents
     * stay idle (docs/session-compaction.md#interrupt-and-compact). Refused with `CONFLICT` while Airplane Mode is on.
     */
    'session.interruptAndCompact': {
        ...commandPolicy('server', 'control'),
        params: z.object({}),
        result: sessionInterruptCompactionResultSchema,
    },
    /**
     * Airplane Mode (docs/airplane-mode.md): interrupts running turns and compacts eligible Sessions, then stops every
     * Agent until the user resumes. Entering returns at once with the `compacting` phase; progress arrives as
     * `session.airplaneModeChanged`.
     */
    'session.enterAirplaneMode': {
        ...commandPolicy('server', 'control'),
        params: z.object({}),
        result: airplaneModeStateSchema,
    },
    /**
     * Stops waiting for the submitted compactions and parks every Agent now.
     */
    'session.skipAirplaneModeCompaction': {
        ...commandPolicy('server', 'control'),
        params: z.object({}),
        result: airplaneModeStateSchema,
    },
    /**
     * Leaves Airplane Mode and relaunches the Agents of `sessionIds`, which must be among the parked Sessions. The rest
     * stay detached and resume individually through `session.resume`.
     */
    'session.exitAirplaneMode': {
        ...commandPolicy('server', 'control'),
        params: z.object({ sessionIds: z.array(identifierSchema).max(1_000) }),
        result: airplaneModeStateSchema,
    },
    'session.airplaneModeStatus': {
        ...commandPolicy('server', 'read'),
        params: z.object({}),
        result: airplaneModeStateSchema,
    },
    /**
     * Relaunches the Sessions the last quit's "Stop Tasks" ended, on their bound conversations, and tells the Agents
     * that were still working to continue (docs/session-quit-restore.md). Consumes the record: a second call restores
     * nothing.
     */
    'session.restoreQuitStopped': {
        ...commandPolicy('server', 'control'),
        params: z.object({}),
        result: sessionRestoreQuitStoppedResultSchema,
    },
    /**
     * How many Sessions `session.restoreQuitStopped` would bring back, read without consuming the record, so a launch
     * can offer the restore.
     */
    'session.quitStoppedCount': {
        ...commandPolicy('server', 'read'),
        params: z.object({}),
        result: sessionQuitStoppedCountResultSchema,
    },
    /**
     * How many Agents are working and which Sessions need the user, without reading the Session list. The menu bar
     * reads it while no window is open, and Server Core reads it to keep the Mac awake while work continues.
     */
    'session.workSummary': {
        ...commandPolicy('server', 'read'),
        params: z.object({}),
        result: sessionWorkSummarySchema,
    },
    /**
     * Finds Agent conversations across every provider's history on this machine, open, archived, or never in Caxri, by
     * title, conversation or Session ID, folder, and user or Agent message text. Available to the owner and to Agents
     * holding `sessions.read`; paired devices remain gated to `mobile.session.search` by the mobile gateway role
     * allowlist.
     */
    'session.search': {
        ...commandPolicy('server', 'read', ['sessions.read']),
        params: sessionSearchParametersSchema,
        result: sessionSearchResultSchema,
    },
    /**
     * Reads a bounded window of one conversation's indexed messages around a `session.search` match, for the search
     * dialog's preview and Agent lookup. Read-only: it never creates a Session or touches the database, and it answers
     * from the index without re-reading the transcript. Available to the owner and to Agents holding `sessions.read`.
     */
    'session.searchPreview': {
        ...commandPolicy('server', 'read', ['sessions.read']),
        params: sessionSearchPreviewParametersSchema,
        result: sessionSearchPreviewResultSchema,
    },
    /**
     * Adds a conversation found only in a provider's own history as a new Session with a parked Agent Terminal, in the
     * Project containing its folder (added when none does). Opening the Session resumes the conversation. The owner's
     * clients import anywhere; Core forwards an Agent's call bound to its own Project scope
     * (`session.importConversationInternal`), and every other principal is refused.
     */
    'session.importConversation': {
        ...commandPolicy('server', 'write', ['projects.write']),
        params: sessionImportConversationParametersSchema,
        result: sessionImportConversationResultSchema,
    },
    /**
     * Every Agent conversation the Session's Terminals have been bound to, from the usage ledger, so the Session hover
     * card or an Agent can inspect conversations a Session has held.
     */
    'session.agentHistory': {
        ...commandPolicy('server', 'read', ['sessions.read']),
        params: z.object({ sessionId: identifierSchema }),
        result: sessionAgentHistoryResultSchema,
    },
    /**
     * Brings back a conversation from `session.agentHistory` as a parked Agent Terminal in the same Session; revealing
     * it resumes the conversation. A conversation one of the Session's Terminals still holds returns that Terminal.
     */
    'session.reopenConversation': {
        ...serverWrite,
        params: sessionReopenConversationParametersSchema,
        result: sessionReopenConversationResultSchema,
    },
    /**
     * Condenses another Session's Agent conversation into a Caxri-owned Markdown file and returns its path, so a
     * composer can cite it as `@<path>`. The Server reads the transcript; the conversation never crosses the bridge.
     */
    'session.conversationReference': {
        ...commandPolicy('server', 'control'),
        idempotency: 'none',
        params: sessionConversationReferenceParametersSchema,
        result: sessionConversationReferenceResultSchema,
    },
    'session.reorder': {
        ...serverWrite,
        params: sessionReorderParametersSchema,
        result: z.null(),
    },
    'session.create': {
        ...serverWrite,
        params: z.object({
            projectId: identifierSchema,
            defaultAgent: terminalKindSchema.nullable(),
            /**
             * `chat` starts `defaultAgent` as an Agent Chat; it requires a provider whose catalog entry declares
             * `capabilities.chat`. Defaults to a PTY.
             */
            surface: terminalSurfaceSchema.optional(),
            /**
             * Client-generated UUIDs used when the Renderer optimistically mounts the new Session before IPC settles.
             */
            sessionId: z.uuid().optional(),
            terminalId: z.uuid().optional(),
            /**
             * The window that becomes active on the new Session. Supplied by Desktop Main.
             */
            ...windowKeyParameter,
        }),
        result: z.object({
            session: sessionRecordSchema,
            terminal: terminalRecordSchema.nullable(),
            sessionState: sessionStateSchema.optional(),
            chatSnapshot: agentChatSnapshotSchema.optional(),
            windowOpenSessions: z
                .record(windowKeySchema, z.array(identifierSchema).max(64))
                .optional(),
        }),
    },
    'session.delete': {
        ...desktopWrite,
        params: windowSessionParameters,
        result: z.union([canceledResultSchema, bootstrapStateSchema]),
    },
    /**
     * Deletes a Session only while it is still an untouched new Chat, without a confirmation: the Activity view's New
     * Session flow drops the empty Session the user left or replaced. Server Core decides emptiness itself (every
     * Terminal is a Chat that never received input and shows no conversation), so a Client cannot use this to delete
     * real work; anything else answers `discarded: false` and stays.
     */
    'session.discardIfEmpty': {
        ...commandPolicy('server', 'write', ['sessions.write']),
        params: windowSessionParameters,
        result: z.object({ discarded: z.boolean() }),
    },
    /**
     * Bulk variant used by the Archived Sessions manager: one native confirmation covers every listed Session.
     */
    'session.deleteMany': {
        ...desktopWrite,
        params: z.object({
            sessionIds: sessionIdBatchSchema,
            ...windowKeyParameter,
        }),
        result: z.union([canceledResultSchema, bootstrapStateSchema]),
    },
    /**
     * Makes `sessionId` the Session the requesting window shows (its only Open Session) and touches its recency. A
     * Session open in another window brings that window forward instead. `windowKey` is supplied by Desktop Main from
     * the trusted sender, never by a Renderer.
     */
    'session.select': {
        ...serverWrite,
        params: windowSessionParameters,
        result: windowSessionResultSchema,
    },
    'session.markRead': {
        ...commandPolicy('server', 'write', ['sessions.write']),
        params: z.object({
            sessionId: identifierSchema,
            attentionGeneration: z.number().int().nonnegative(),
        }),
        result: sessionAttentionReadResult,
    },
    /**
     * Resolves the Session's Pending Attention for the generation the Client showed, and acknowledges it too. A newer
     * generation (a turn that ended after the Client rendered the row) is left pending, so a late click never clears
     * news the user has not seen.
     */
    'session.markDone': {
        ...commandPolicy('server', 'write', ['sessions.write']),
        params: z.object({
            sessionId: identifierSchema,
            attentionGeneration: z.number().int().nonnegative(),
        }),
        result: sessionAttentionDoneResult,
    },
    /**
     * `session.markDone` for a whole Needs attention queue in one transaction and one row republish. Each entry carries
     * the generation the Client showed, with the same guard: a newer generation stays pending. A Session archived or
     * deleted since the Client rendered it is skipped rather than failing the batch, since the user asked to clear what
     * is left, not to assert that every row still exists.
     */
    'session.markDoneMany': {
        ...commandPolicy('server', 'write', ['sessions.write']),
        params: z.object({
            sessions: z.array(sessionMarkDoneEntry).min(1).max(SESSION_MARK_DONE_BATCH_MAX),
        }),
        result: z.object({ resolvedSessionIds: z.array(identifierSchema) }),
    },
    /**
     * Owner-only: a title is the user's own naming, so neither an Agent Endpoint nor a paired phone sets it.
     */
    'session.rename': {
        ...ownerOnlyCommandPolicy('server', 'write', ['sessions.write']),
        params: z.object({
            sessionId: identifierSchema,
            title: sessionRenameTitleSchema,
        }),
        result: sessionRecordSchema,
    },
    /**
     * Asks the Session's primary Agent provider for a title derived from its conversation, without applying it. The
     * caller commits the suggestion through `session.rename`, so it carries the same manual ownership as a typed name.
     */
    'session.suggestTitle': {
        ...commandPolicy('server', 'read'),
        params: z.object({ sessionId: identifierSchema }),
        result: z.object({ title: sessionRenameTitleSchema }),
    },
    /**
     * Pinning is a durable user choice, not activity: it never touches `sidebarOrder` or the Session Activity clock, so
     * a pinned Session keeps its place inside its own Project group.
     */
    'session.setPinned': {
        ...ownerOnlyCommandPolicy('server', 'write', ['sessions.write']),
        params: z.object({ sessionId: identifierSchema, pinned: z.boolean() }),
        result: sessionRecordSchema,
    },
    /**
     * Reorders the Pinned group. Shares `session.reorder`'s drag shape because it is the same gesture on a second list;
     * the two write different columns and never see each other's rows.
     */
    'session.reorderPinned': {
        ...serverWrite,
        params: sessionReorderParametersSchema,
        result: z.null(),
    },
    /**
     * `worktree` answers the confirmation `session.archiveWorktreePlan` asked for. Omitted, as every CLI and Agent
     * archive does, Server Core removes the Session's worktree only when `workbench.removeWorktreeOnArchive` is on and
     * its pull request is merged.
     */
    'session.archive': {
        ...sessionIdWrite,
        params: z.object({
            sessionId: identifierSchema,
            worktree: sessionArchiveWorktreeChoiceSchema.optional(),
        }),
    },
    /**
     * What archiving this Session would do to its worktree, so the archive action can ask before removing a worktree
     * whose pull request is not merged. Resolves the Session's pull request, which may query GitHub.
     */
    'session.archiveWorktreePlan': {
        ...commandPolicy('server', 'read'),
        params: z.object({ sessionId: identifierSchema }),
        result: sessionArchiveWorktreePlanSchema,
    },
    /**
     * Main's native confirmation before archiving removes a worktree whose pull request is not merged. Deleting the
     * folder takes its ignored files with it, so it gets the native sheet DESIGN.md reserves for destructive actions.
     * Main only asks; the Renderer sends `session.archive` with the answer, or nothing when the user cancels.
     */
    'session.confirmArchiveWorktree': {
        ...commandPolicy('desktop', 'control'),
        params: sessionArchiveWorktreeConfirmationSchema,
        result: z.object({ choice: z.enum(['remove', 'keep', 'cancel']) }),
    },
    'session.unarchive': {
        ...serverWrite,
        params: z.object({
            sessionId: identifierSchema,
            placement: sessionRestorePlacementSchema,
        }),
        result: sessionRecordSchema,
    },
    'session.unarchiveMany': {
        ...serverWrite,
        params: z.object({
            sessionIds: sessionIdBatchSchema,
            placement: sessionRestorePlacementSchema,
        }),
        result: z.array(sessionRecordSchema),
    },
    'session.detach': sessionIdWrite,
    'session.resume': {
        ...sessionIdWrite,
        params: windowSessionParameters,
        result: windowSessionResultSchema,
    },
    /**
     * Desktop-visible read of the in-memory "Always allow in this Session" grant (issue caxri#1295). Never durable, so
     * this is its own command rather than a `sessionRecordSchema` field; see `permissionAutoAllowStatusSchema`.
     */
    'session.permissionAutoAllowStatus': {
        ...ownerOnlyCommandPolicy('server', 'read', ['sessions.read']),
        params: z.object({ sessionId: identifierSchema }),
        result: permissionAutoAllowStatusSchema,
    },
    /**
     * Desktop's revoke entry point for the same grant. Only mobile's `mobile.attention.answer` can enable it (a
     * `control`-role paired device); Desktop only ever observes and revokes.
     */
    'session.revokePermissionAutoAllow': {
        ...commandPolicy('server', 'write', ['sessions.write']),
        params: z.object({ sessionId: identifierSchema }),
        result: permissionAutoAllowStatusSchema,
    },
    'session.updateState': {
        ...serverWrite,
        params: sessionStateSchema,
        result: sessionStateSchema,
    },
} as const satisfies Record<string, MethodSpec>;

/**
 * Core binds `session.importConversation` to the caller's Project scope; the caller never supplies it.
 */
export const sessionInternalMethods = {
    'session.importConversationInternal': {
        ...serverWrite,
        params: sessionImportConversationParametersSchema.extend({
            /**
             * Projects an Agent caller may import into, or `null` for the owner's own clients. A scoped import never
             * adds a top-level Project and refuses a conversation that lands, or is already held, outside these
             * Projects.
             */
            projectScope: z.array(identifierSchema).max(128).nullable(),
        }),
        result: sessionImportConversationResultSchema,
    },
    /**
     * `session.search` bound to a paired device's Project grant: only open and archived Sessions inside `projectScope`
     * are searched, so neither another Project's Sessions nor an external conversation can reach the device.
     */
    'session.searchInternal': {
        ...commandPolicy('server', 'read'),
        params: sessionSearchParametersSchema.extend({
            projectScope: z.array(identifierSchema).max(128),
        }),
        result: sessionSearchResultSchema,
    },
} as const satisfies Record<string, MethodSpec>;
