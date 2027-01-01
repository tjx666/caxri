import type { CaxriMethod } from '@caxri/protocol';

export type MobileRequestKind = 'fast-read' | 'mutation' | 'slow-read';

const fastMobileReadMethods: ReadonlySet<CaxriMethod> = new Set([
    'mobile.dashboard',
    'mobile.session.show',
    'mobile.session.recent',
    'mobile.session.archived',
    'mobile.session.menuState',
    'mobile.session.referenceCandidates',
    'mobile.agent.availability',
    'mobile.agent.actions',
    'mobile.agentChat.requests',
    'mobile.agentChat.readUsage',
    'mobile.agentChat.readQueued',
    'mobile.agentChat.continuationTargets',
    'mobile.attention.list',
    'mobile.botInbox.list',
    'mobile.host.status',
    'mobile.panels.list',
    'mobile.workbenchRoot.list',
    'mobile.desktopUpdate.read',
    'mobile.preview.list',
    /**
     * Read right after every connection and on each direct-route probe; as a mutation it would hold back the Relay to
     * direct upgrade it serves.
     */
    'mobile.computer.routes',
    'mobile.connection.diagnostics',
    'mobile.connection.speedTest',
    'terminal.preview',
]);

/**
 * Side-effect-free reads whose payload can be large or slow to build on the computer (full clipped messages, HTML
 * cards, diffs, trees, searches, files, video metadata). They keep the full 15s deadline without holding up Relay route
 * upgrades or disconnecting the socket when they time out.
 */
const slowMobileReadMethods: ReadonlySet<CaxriMethod> = new Set([
    'mobile.agentChat.read',
    'mobile.agentChat.readMessage',
    'mobile.agentChat.readHtmlRender',
    'mobile.agentChat.readImage',
    'mobile.agentChat.readTask',
    'mobile.agentChat.readHistory',
    'mobile.timeline.read',
    'mobile.timeline.readMessage',
    'mobile.changes.list',
    'mobile.changes.diff',
    'mobile.session.search',
    'mobile.tree.children',
    'mobile.files.list',
    'mobile.files.read',
    'mobile.files.search',
    'mobile.pullRequest.read',
    'mobile.agentUsage.read',
    'mobile.update.check',
    'mobile.update.prepare',
    'mobile.video.read',
    'mobile.video.open',
    'mobile.project.browse',
    'mobile.diagnostics.reportExit',
    'mobile.diagnostics.reportHomeNotice',
]);

export const classifyMobileRequest = (method: CaxriMethod): MobileRequestKind => {
    if (fastMobileReadMethods.has(method)) return 'fast-read';
    if (slowMobileReadMethods.has(method)) return 'slow-read';
    return 'mutation';
};
