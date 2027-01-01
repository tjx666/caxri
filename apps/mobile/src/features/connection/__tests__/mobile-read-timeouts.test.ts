import { describe, expect, it } from 'vitest';

import { classifyMobileRequest } from '../mobile-read-timeouts';

describe('classifyMobileRequest', () => {
    it.each([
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
        'mobile.computer.routes',
        'mobile.connection.diagnostics',
        'mobile.connection.speedTest',
        'terminal.preview',
    ] as const)('classifies %s as fast-read', (method) => {
        expect(classifyMobileRequest(method)).toBe('fast-read');
    });

    it.each([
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
    ] as const)('classifies %s as slow-read', (method) => {
        expect(classifyMobileRequest(method)).toBe('slow-read');
    });

    it.each([
        'project.query',
        'mobile.agentChat.send',
        'mobile.session.create',
        'mobile.terminal.input',
        'mobile.files.write',
    ] as const)('keeps %s classified as mutation', (method) => {
        expect(classifyMobileRequest(method)).toBe('mutation');
    });
});
