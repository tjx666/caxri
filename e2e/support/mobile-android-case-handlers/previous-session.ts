import type { BootstrapState } from '@caxri/protocol';

import { pageRequest } from '../helpers';
import { createMobileAcceptanceFixture } from '../mobile-acceptance-fixture';
import type { MobileAgentScenarioEnvironment } from '../mobile-agent-actions-scenarios';
import { capture, concludeScenario } from '../mobile-agent-actions-scenarios';
import { createMobileAgentChatDriver } from '../mobile-agent-chat-driver';
import { hasCheck, isReachedWithin, waitForCheck } from '../mobile-agent-chat-helpers';
import {
    adbShell,
    androidBounds,
    mobileSemantics,
    observeMobileNode,
    tapMobileCheck,
    tapMobileCheckByBounds,
    waitForMobile,
} from '../mobile-android';
import type { MobileAndroidCaseHandler } from '../mobile-android-case-registry';
import { executeMobilePreviousSessionScenario } from '../mobile-previous-session-scenario';

const ALPHA_TITLE = 'Alpha 接口排查';
const BETA_TITLE = 'Beta 发布检查';
const UNCHATTED_TITLE = '未聊过会话';

const isDetailTitleShown = async (serial: string, title: string): Promise<boolean> => {
    try {
        await waitForMobile(
            () =>
                observeMobileNode(serial, 'session-detail-title', { kind: 'equals', value: title }),
            (observation) => observation.exists && observation.textMatches === true,
            15_000,
        );
        return true;
    } catch {
        return false;
    }
};

const readLastUserMessageAt = async (
    page: Parameters<typeof pageRequest>[0],
    sessionId: string,
): Promise<number | undefined> => {
    const bootstrap = await pageRequest<BootstrapState>(page, 'app.bootstrap');
    return bootstrap.sessions.find((session) => session.id === sessionId)?.lastUserMessageAt;
};

/**
 * `MOB-SESSION-RECENT-CHATTED-01`: verifies the "Recently Chatted" entry placed immediately left of Search in the
 * mobile Session home header: empty state before any message, cross-Project ordering by `lastUserMessageAt` even while
 * the home list is filtered to a single Project, exclusion of unchatted Sessions, and tapping a row to open that
 * Session detail.
 */
async function executeMobileRecentChattedScenario(
    environment: MobileAgentScenarioEnvironment,
    artifacts: string[],
): Promise<void> {
    const { serial } = environment;
    const mobile = await createMobileAcceptanceFixture({
        chatProvider: 'claude',
        mode: 'agent-chat',
        serial,
    });
    try {
        const { page } = mobile.running;
        const alphaSessionId = mobile.allowedSessionId;
        if (!alphaSessionId || !mobile.agentChat) {
            throw new Error('Allowed Claude Chat Session is unavailable');
        }
        const unchatted = await pageRequest<{ session: { id: string } }>(page, 'session.create', {
            defaultAgent: 'shell',
            projectId: mobile.allowedProjectId,
        });
        const betaCreated = await pageRequest<{
            session: { id: string };
            terminal: { id: string } | null;
        }>(page, 'session.create', {
            defaultAgent: 'claude',
            projectId: mobile.deniedProjectId,
            surface: 'chat',
        });
        if (!betaCreated.terminal) {
            throw new Error('Second Project Claude Chat terminal is unavailable');
        }
        const betaSessionId = betaCreated.session.id;
        const betaDriver = createMobileAgentChatDriver(page, betaCreated.terminal.id);
        if (mobile.deniedSessionId) {
            await pageRequest(page, 'session.delete', { sessionId: mobile.deniedSessionId });
        }
        await pageRequest(page, 'session.rename', {
            sessionId: alphaSessionId,
            title: ALPHA_TITLE,
        });
        await pageRequest(page, 'session.rename', {
            sessionId: betaSessionId,
            title: BETA_TITLE,
        });
        await pageRequest(page, 'session.rename', {
            sessionId: unchatted.session.id,
            title: UNCHATTED_TITLE,
        });

        await mobile.pair({
            projectIds: [mobile.deniedProjectId],
            readyCheckId: `session-row-${betaSessionId}`,
        });

        const homeNodes = await waitForCheck(serial, 'session-recent-button', 15_000);
        const recentBounds = androidBounds(
            homeNodes.find((node) => node.checkId === 'session-recent-button')?.bounds ?? '',
        );
        const searchBounds = androidBounds(
            homeNodes.find((node) => node.checkId === 'session-search-button')?.bounds ?? '',
        );
        const isButtonLeftOfSearch =
            Boolean(recentBounds && searchBounds) &&
            recentBounds!.right <= searchBounds!.left + 4 &&
            Math.abs(
                (recentBounds!.top + recentBounds!.bottom) / 2 -
                    (searchBounds!.top + searchBounds!.bottom) / 2,
            ) <= 8;

        // Before any message is sent, opening Recently Chatted shows the empty state.
        await tapMobileCheck(serial, 'session-recent-button');
        const isEmptyShown = await isReachedWithin(
            serial,
            (nodes) => hasCheck(nodes, 'recent-chatted-empty'),
            15_000,
        );
        await capture(environment, 'empty', artifacts);
        await adbShell(serial, ['input', 'keyevent', 'KEYCODE_BACK']);
        await isReachedWithin(serial, (nodes) => !hasCheck(nodes, 'recent-chatted-sheet'), 10_000);

        // Send a message in Alpha first, then in Beta, so Beta ranks ahead of Alpha across Projects.
        await mobile.agentChat.send({ text: 'hello from alpha' });
        const alphaTimestamp = await waitForMobile(
            () => readLastUserMessageAt(page, alphaSessionId),
            (timestamp) => typeof timestamp === 'number' && timestamp > 0,
            20_000,
        );
        await waitForMobile(
            () => mobile.agentChat!.read(),
            (snapshot) =>
                snapshot.status === 'ready' && !snapshot.activeTurnId && snapshot.turns.length > 0,
            20_000,
        );
        await betaDriver.send({ text: 'hello from beta' });
        const betaTimestamp = await waitForMobile(
            () => readLastUserMessageAt(page, betaSessionId),
            (timestamp) => typeof timestamp === 'number' && timestamp > alphaTimestamp!,
            20_000,
        );
        await waitForMobile(
            () => betaDriver.read(),
            (snapshot) =>
                snapshot.status === 'ready' && !snapshot.activeTurnId && snapshot.turns.length > 0,
            20_000,
        );

        // Narrow the home list to Alpha's Project only; Recently Chatted must still list Beta above Alpha.
        const alphaChip = `project-filter-${mobile.allowedProjectId}`;
        await waitForCheck(serial, alphaChip, 15_000);
        await tapMobileCheckByBounds(serial, alphaChip);
        const isFilteredToAlpha = await isReachedWithin(
            serial,
            (nodes) => nodes.some((node) => node.checkId === alphaChip && node.selected === true),
            10_000,
        );
        await capture(environment, 'filtered-home', artifacts);

        await tapMobileCheck(serial, 'session-recent-button');
        const isCrossProjectListed = await isReachedWithin(
            serial,
            (nodes) =>
                hasCheck(nodes, 'recent-chatted-list') &&
                hasCheck(nodes, `recent-chatted-session-${betaSessionId}`) &&
                hasCheck(nodes, `recent-chatted-session-${alphaSessionId}`),
            15_000,
        );
        const sheetNodes = await mobileSemantics(serial);
        const betaRowBounds = androidBounds(
            sheetNodes.find((node) => node.checkId === `recent-chatted-session-${betaSessionId}`)
                ?.bounds ?? '',
        );
        const alphaRowBounds = androidBounds(
            sheetNodes.find((node) => node.checkId === `recent-chatted-session-${alphaSessionId}`)
                ?.bounds ?? '',
        );
        const isBetaRankedAboveAlpha =
            Boolean(betaRowBounds && alphaRowBounds) && betaRowBounds!.top < alphaRowBounds!.top;
        const isUnchattedExcluded = !hasCheck(
            sheetNodes,
            `recent-chatted-session-${unchatted.session.id}`,
        );
        await capture(environment, 'populated-sheet', artifacts);

        await tapMobileCheckByBounds(serial, `recent-chatted-session-${betaSessionId}`);
        const isOpenedBetaDetail = await isDetailTitleShown(serial, BETA_TITLE);
        await capture(environment, 'opened-beta-detail', artifacts);

        const checks = {
            buttonLeftOfSearch: isButtonLeftOfSearch,
            emptyShown: isEmptyShown,
            filteredToAlpha: isFilteredToAlpha,
            crossProjectListed: isCrossProjectListed,
            betaRankedAboveAlpha: isBetaRankedAboveAlpha,
            unchattedExcluded: isUnchattedExcluded,
            openedBetaDetail: isOpenedBetaDetail,
        };
        await concludeScenario(
            environment,
            artifacts,
            { ...checks, betaNewerThanAlpha: (betaTimestamp ?? 0) > (alphaTimestamp ?? 0) },
            checks,
        );
    } finally {
        await mobile.stop();
    }
}

export const handlers = {
    'MOB-SESSION-PREVIOUS-01': executeMobilePreviousSessionScenario,
    'MOB-SESSION-RECENT-CHATTED-01': executeMobileRecentChattedScenario,
} satisfies Record<string, MobileAndroidCaseHandler>;
