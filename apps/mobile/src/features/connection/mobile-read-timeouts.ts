import type { CaxriMethod } from '@caxri/protocol';

export type MobileRequestKind = 'fast-read' | 'mutation' | 'slow-read';

const fastMobileReadMethods: ReadonlySet<CaxriMethod> = new Set([
    'mobile.dashboard',
    'mobile.session.show',
    'mobile.session.archived',
    'mobile.agent.availability',
    'mobile.botInbox.list',
    'mobile.host.status',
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
 * cards). They keep the full 15s deadline without holding up Relay route upgrades or disconnecting the socket when they
 * time out.
 */
const slowMobileReadMethods: ReadonlySet<CaxriMethod> = new Set([
    'mobile.agentChat.readMessage',
    'mobile.agentChat.readHtmlRender',
]);

export const classifyMobileRequest = (method: CaxriMethod): MobileRequestKind => {
    if (fastMobileReadMethods.has(method)) return 'fast-read';
    if (slowMobileReadMethods.has(method)) return 'slow-read';
    return 'mutation';
};
