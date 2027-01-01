import type { MobileDeviceRole } from '@caxri/protocol';

const mobileEveryRoleMethods = [
    'mobile.panels.list',
    'mobile.tree.children',
    'mobile.files.list',
    'mobile.files.read',
    'mobile.files.search',
    'mobile.attention.list',
    'mobile.pullRequest.read',
    'mobile.workbenchRoot.list',
    /**
     * Plan limits and public status pages are account facts; the speed source is chosen among this device's Sessions.
     */
    'mobile.agentUsage.read',
    /**
     * Every paired role may update its own app; the bundle is Desktop's public build artifact, not Project data.
     */
    'mobile.update.check',
    'mobile.update.prepare',
    /**
     * A phone reporting its own previous exit or Session home notice transitions reads no Desktop data.
     */
    'mobile.diagnostics.reportExit',
    'mobile.diagnostics.reportHomeNotice',
    /**
     * The computer's current private addresses, which every pairing link already carried; a phone needs them to reach
     * the computer directly after it changed networks.
     */
    'mobile.computer.routes',
    'mobile.connection.diagnostics',
    'mobile.connection.speedTest',
    /**
     * Answering an action the computer pushed to this phone reports what the phone itself did; it reads no Desktop
     * data.
     */
    'mobile.deviceAction.complete',
    /**
     * A video a Chat message cites is part of a message every role can read; showing and playing it changes nothing.
     */
    'mobile.video.read',
    'mobile.video.open',
] as const;

/**
 * The explicit method set each paired-device role may call. A role grant never authorizes a resource by itself; the
 * access controller still resolves every Project, Session, and Terminal through principal-scoped queries.
 */
const mobileGatewayMethodsByRole = {
    view: [
        'mobile.dashboard',
        'mobile.agentChat.read',
        'mobile.agentChat.requests',
        'mobile.agentChat.readImage',
        'mobile.agentChat.readHtmlRender',
        'mobile.agentChat.readTask',
        'mobile.agentChat.readHistory',
        'mobile.agentChat.readUsage',
        'mobile.agentChat.dismissUsageNotice',
        'mobile.agentChat.readMessage',
        'mobile.session.show',
        'mobile.timeline.read',
        'mobile.timeline.readMessage',
        'mobile.changes.list',
        'mobile.changes.diff',
        'mobile.agent.availability',
        'mobile.agent.actions',
        'mobile.session.archived',
        'mobile.session.recent',
        'mobile.session.search',
        'terminal.preview',
        ...mobileEveryRoleMethods,
    ],
    reply: [
        'mobile.dashboard',
        'mobile.agentChat.read',
        'mobile.agentChat.requests',
        'mobile.agentChat.readImage',
        'mobile.agentChat.readHtmlRender',
        'mobile.agentChat.readTask',
        'mobile.agentChat.readHistory',
        'mobile.agentChat.readUsage',
        'mobile.agentChat.dismissUsageNotice',
        'mobile.agentChat.readMessage',
        /**
         * Sending is a reply device's whole job; Retry only resumes a failed Chat so that reply can be delivered.
         */
        'mobile.agentChat.send',
        'mobile.agentChat.retry',
        /**
         * The model and effort decide how the reply device's own next message runs, so choosing them belongs with
         * sending it, as the Desktop composer keeps the picker beside the input.
         */
        'mobile.agentChat.configure',
        /**
         * Deleting, steering with, or resuming a queued follow-up acts on messages this device could have sent, so it
         * carries the same grant as sending them, as the Desktop queue sits above the composer.
         */
        'mobile.agentChat.removeQueued',
        'mobile.agentChat.sendQueuedNow',
        'mobile.agentChat.resumeQueue',
        /**
         * Edit takes the message out of the queue for this device to send again (or rewrites it where it stands), so it
         * needs the same grant; reading the text to edit rides with it.
         */
        'mobile.agentChat.takeQueued',
        'mobile.agentChat.readQueued',
        'mobile.agentChat.editQueued',
        /**
         * "Edit from here" replaces a message this device could have sent and sends the new one, so it carries the
         * sending grant, as an edited queued message does.
         */
        'mobile.agentChat.rewind',
        /**
         * A slash command is typed and sent from the composer like a message, so it carries the sending grant.
         */
        'mobile.agentChat.runCommand',
        /**
         * The usage-limit and usage guard cards' actions decide how this Chat's next turn runs (Continue now starts it,
         * Continue anyway admits it, Generate hand-off writes the brief its work continues from), so they carry the
         * sending grant, as Desktop keeps them beside the composer.
         */
        'mobile.agentChat.usageLimitWait',
        'mobile.agentChat.generateHandoff',
        'mobile.agentChat.bypassUsageGuard',
        'mobile.agentChat.continueWithModel',
        'mobile.session.show',
        'mobile.timeline.read',
        'mobile.timeline.readMessage',
        'mobile.changes.list',
        'mobile.changes.diff',
        'mobile.agent.availability',
        'mobile.agent.actions',
        'mobile.session.archived',
        'mobile.session.recent',
        'mobile.session.search',
        'terminal.preview',
        'session.markRead',
        'session.markDone',
        'mobile.agent.submit',
        'mobile.image.upload',
        'mobile.file.upload',
        /**
         * Citing another Session with `@` belongs to writing a message, so it carries the reply grant.
         */
        'mobile.session.conversationReference',
        'mobile.session.referenceCandidates',
        ...mobileEveryRoleMethods,
    ],
    control: [
        'mobile.dashboard',
        'mobile.agentChat.read',
        'mobile.agentChat.requests',
        'mobile.agentChat.readImage',
        'mobile.agentChat.readHtmlRender',
        'mobile.agentChat.readTask',
        'mobile.agentChat.readHistory',
        'mobile.agentChat.readUsage',
        'mobile.agentChat.dismissUsageNotice',
        'mobile.agentChat.readMessage',
        'mobile.agentChat.send',
        'mobile.agentChat.retry',
        'mobile.agentChat.configure',
        'mobile.agentChat.removeQueued',
        'mobile.agentChat.sendQueuedNow',
        'mobile.agentChat.resumeQueue',
        'mobile.agentChat.takeQueued',
        'mobile.agentChat.readQueued',
        'mobile.agentChat.editQueued',
        'mobile.agentChat.rewind',
        'mobile.agentChat.runCommand',
        'mobile.agentChat.usageLimitWait',
        'mobile.agentChat.generateHandoff',
        'mobile.agentChat.bypassUsageGuard',
        'mobile.agentChat.continueWithModel',
        /**
         * Approvals, answers, and Stop match `mobile.attention.answer` and `agent.control.interrupt`: control only.
         */
        'mobile.agentChat.respond',
        'mobile.agentChat.implementPlan',
        'mobile.agentChat.interrupt',
        /**
         * Stopping a background task is Stop for one piece of the Agent's work, so it carries Stop's grant.
         */
        'mobile.agentChat.stopTask',
        'mobile.session.show',
        'mobile.timeline.read',
        'mobile.timeline.readMessage',
        'mobile.changes.list',
        'mobile.changes.diff',
        'mobile.agent.availability',
        'mobile.agent.actions',
        'terminal.preview',
        'session.markRead',
        'session.markDone',
        'mobile.agent.submit',
        'mobile.image.upload',
        'mobile.file.upload',
        'mobile.session.conversationReference',
        'mobile.session.referenceCandidates',
        'agent.control.interrupt',
        'mobile.session.archived',
        'mobile.session.recent',
        'mobile.session.search',
        'mobile.session.create',
        'mobile.session.rename',
        'mobile.session.archive',
        'mobile.session.restore',
        'mobile.session.setPinned',
        /**
         * Deleting removes the Session's metadata for good, so it stays with the role that can already archive it.
         * Rename with AI only fills the rename field, so it rides with Rename.
         */
        'mobile.session.delete',
        'mobile.session.suggestTitle',
        /**
         * Restart and Detach end the Agent's running turn, as `mobile.terminal.switchSurface` may, so they carry Stop's
         * grant with Resume. Handing a Session to Caxri Bot lets it start work there unattended, and Reopen
         * Conversation relaunches an Agent, so both stay with the role that can already start a Session. The menu state
         * read only feeds those entries.
         */
        'mobile.session.menuState',
        'mobile.session.restartAgent',
        'mobile.session.detach',
        'mobile.session.resume',
        'mobile.session.reopenConversation',
        'mobile.session.handOverToBot',
        'mobile.session.takeBackFromBot',
        /**
         * Fork and Continue in Another Agent start an Agent in a new Session, as `mobile.session.create` does, so they
         * carry its grant; the targets read only feeds the continue menu.
         */
        'mobile.agentChat.fork',
        'mobile.agentChat.continuationTargets',
        'mobile.agentChat.continueInAgent',
        /**
         * Merging publishes the Session's work on GitHub and cannot be undone from Caxri, so it carries the control
         * grant, like archiving the Session that produced it.
         */
        'mobile.pullRequest.merge',
        /**
         * Switching the Session's worktree moves what Desktop's Files, Changes, and editor show too, so it carries the
         * control grant, like the other Session layout changes.
         */
        'mobile.workbenchRoot.select',
        /**
         * A tree row's inline action can be that same merge (the Status panel's per-repository `Merge`), so it carries
         * the same grant.
         */
        'mobile.tree.executeCommand',
        'mobile.terminal.takeOver',
        'mobile.terminal.release',
        'mobile.terminal.input',
        'mobile.terminal.scroll',
        /**
         * Switching replaces the Agent's process and may stop its running turn, so it carries Stop's grant.
         */
        'mobile.terminal.switchSurface',
        'mobile.project.browse',
        'mobile.project.add',
        'mobile.project.reorder',
        'mobile.computer.rename',
        'mobile.files.write',
        'mobile.attention.answer',
        /**
         * "Always allow in this Session" (issue caxri#1295) is control-only, matching `mobile.attention.answer`'s grant
         * path; `view` and `reply` devices keep their read-only rules.
         */
        'mobile.attention.autoAllowRevoke',
        /**
         * The Bot Inbox spans every Project, not only this device's grant, so it stays with the role that can already
         * browse the whole Mac (`mobile.project.browse`).
         */
        'mobile.botInbox.list',
        'mobile.botInbox.reply',
        /**
         * Computer status names Sessions from every Project and the Mac's busiest processes, so it stays with the role
         * that already sees the whole Mac.
         */
        'mobile.host.status',
        /**
         * Restarting the computer's Caxri ends every running Terminal and Chat on it, beyond any one Project grant.
         */
        'mobile.desktopUpdate.read',
        'mobile.desktopUpdate.download',
        'mobile.desktopUpdate.install',
        /**
         * A preview proxies every HTTP method to a local web server, so it can change that server's state like a
         * browser on the computer; it stays with the role that already drives Terminals.
         */
        'mobile.preview.list',
        'mobile.preview.open',
        ...mobileEveryRoleMethods,
    ],
} as const satisfies Record<MobileDeviceRole, readonly string[]>;

export const isMobileGatewayMethodAllowedForRole = (
    role: MobileDeviceRole,
    method: string,
): boolean => (mobileGatewayMethodsByRole[role] as readonly string[]).includes(method);
