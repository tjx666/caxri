import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { connectToServer } from '@caxri/client/supervise';

import { expect, test } from './support/fixtures.ts';
import {
    createShellSession,
    launchCaxri,
    pageRequest,
    selectedSessionId,
} from './support/helpers.ts';

test('queues concurrent Host open requests by their exact Session targets', async () => {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-desktop-open-queue-e2e-'));
    const userData = join(testDirectory, 'user-data');
    const root = join(testDirectory, 'project');
    const firstFile = join(root, 'first-session.ts');
    const secondFile = join(root, 'second-session.ts');
    await mkdir(root, { recursive: true });
    await Promise.all([
        writeFile(firstFile, 'export const firstSession = true;\n', 'utf8'),
        writeFile(secondFile, 'export const secondSession = true;\n', 'utf8'),
    ]);

    const running = await launchCaxri({ userDataDir: userData, testRootPath: root });
    const client = await connectToServer(userData, 2_000);
    try {
        await createShellSession(running.page);
        const initial = await pageRequest<{
            selectedSessionId?: string;
            sessions: Array<{ id: string; projectId: string }>;
        }>(running.page, 'app.bootstrap');
        const firstSessionId = initial.selectedSessionId;
        if (!firstSessionId) throw new Error('Expected the first Session to be selected');
        const firstSession = initial.sessions.find(({ id }) => id === firstSessionId);
        if (!firstSession) throw new Error('Expected the selected Session record');
        const second = await pageRequest<{ session: { id: string } }>(
            running.page,
            'session.create',
            {
                projectId: firstSession.projectId,
                defaultAgent: 'shell',
            },
        );

        const [first, secondOpen] = await Promise.all([
            client.request('desktop.openFile', {
                path: firstFile,
                sessionId: firstSessionId,
                launchIfNeeded: false,
            }),
            client.request('desktop.openFile', {
                path: secondFile,
                sessionId: second.session.id,
                launchIfNeeded: false,
            }),
        ]);

        /**
         * The Host has routed the request; Renderer work remains asynchronous and ordered below.
         */
        expect(first).toMatchObject({ state: 'requested', sessionId: firstSessionId });
        expect(secondOpen).toMatchObject({ state: 'requested', sessionId: second.session.id });
        await pageRequest(running.page, 'session.select', { sessionId: second.session.id });
        await expect.poll(() => selectedSessionId(running.page)).toBe(second.session.id);
        await expect(
            running.page.locator('.work-tab', { hasText: 'second-session.ts' }),
        ).toBeVisible();
        await pageRequest(running.page, 'session.select', { sessionId: firstSessionId });
        await expect.poll(() => selectedSessionId(running.page)).toBe(firstSessionId);
        await expect(
            running.page.locator('.work-tab', { hasText: 'first-session.ts' }),
        ).toBeVisible();
    } finally {
        client.close();
        try {
            await running.app.close();
        } catch {
            // Ignore close errors during test cleanup.
        }
        await rm(testDirectory, { recursive: true, force: true });
    }
});
