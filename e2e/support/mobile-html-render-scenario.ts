import type { AgentChatSnapshot } from '@caxri/protocol';

import { createMobileAcceptanceFixture } from './mobile-acceptance-fixture';
import type { MobileAgentScenarioEnvironment } from './mobile-agent-actions-scenarios';
import { capture, finish } from './mobile-agent-actions-scenarios';
import {
    hasCheck,
    scrollTimelineTo,
    waitForCheck,
    waitForNoCheck,
} from './mobile-agent-chat-helpers';
import {
    mobileSemantics,
    tapMobileCheck,
    tapMobileCheckByBounds,
    waitForMobile,
} from './mobile-android';
import { runServerDatabase } from './run-server-database';

const CARD_1 = 'htmlr-000000000000000000000001';
const CARD_2 = 'htmlr-000000000000000000000002';
const CARD_3 = 'htmlr-000000000000000000000003';

const isIdle = (snapshot: AgentChatSnapshot): boolean =>
    !snapshot.activeTurnId && snapshot.turns.every((turn) => turn.status !== 'running');

const renderCardHtml = (
    heading: string,
    badge: string,
    rows: Array<[string, string]>,
): string => `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  body {
    margin: 0;
    padding: 14px;
    background: var(--caxri-background, #181a24);
    color: var(--caxri-foreground, #f8f8f2);
    font-family: var(--caxri-font-sans, system-ui, sans-serif);
  }
  .head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
  .title { font-size: 14px; font-weight: 700; }
  .badge {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--caxri-accent, #bd93f9);
    color: var(--caxri-accent-foreground, #181a24);
    font-weight: 600;
  }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .tile {
    border: 1px solid var(--caxri-border, #383a59);
    background: var(--caxri-surface, #21222c);
    border-radius: 8px;
    padding: 10px;
  }
  .label { font-size: 11px; color: var(--caxri-muted, #9ea3b8); margin-bottom: 4px; }
  .val { font-size: 16px; font-weight: 700; color: var(--caxri-success, #50fa7b); }
</style>
</head>
<body>
  <div class="head">
    <div class="title">${heading}</div>
    <span class="badge">${badge}</span>
  </div>
  <div class="grid">
    ${rows
        .map(
            ([label, value]) =>
                `<div class="tile"><div class="label">${label}</div><div class="val">${value}</div></div>`,
        )
        .join('')}
  </div>
</body>
</html>`;

const SETTLE_WEBVIEW_PAINT_MS = 1_500;

/**
 * `MOB-CHAT-HTML-RENDER-01`: verifies controlled inline HTML visual card rendering on Android, including the 2-slot
 * active WebView cap (evicting the oldest of 3 cards to a lightweight tap-to-preview placeholder), inline
 * theme-adaptive rendering of the latest 2 cards, and one-tap fullscreen modal viewing with clean dismissal.
 */
export async function executeMobileHtmlRenderScenario(
    environment: MobileAgentScenarioEnvironment,
    artifacts: string[],
): Promise<void> {
    const { serial } = environment;
    const fixture = await createMobileAcceptanceFixture({ mode: 'agent-chat', serial });
    try {
        const chat = fixture.agentChat;
        const sessionId = fixture.allowedSessionId;
        if (!chat || !sessionId) throw new Error('Chat fixture is unavailable');

        await chat.send({ text: 'hello' });
        const afterFirst = await waitForMobile(
            () => chat.read(),
            (snapshot) => isIdle(snapshot) && snapshot.turns.length > 0,
        );
        const turnId = afterFirst.turns.at(-1)?.id;
        if (!turnId) throw new Error('Expected a finished turn before seeding HTML cards');

        await runServerDatabase('html-render-seed', {
            testDirectory: fixture.testDirectory,
            sessionId,
            turnId,
            cards: [
                {
                    renderId: CARD_1,
                    title: 'Earlier Latency Snapshot',
                    height: 150,
                    html: renderCardHtml('Baseline Metrics', 'v1', [
                        ['P50 Latency', '42 ms'],
                        ['P95 Latency', '118 ms'],
                    ]),
                },
                {
                    renderId: CARD_2,
                    title: 'Build Cache Summary',
                    height: 160,
                    html: renderCardHtml('Build Cache', 'Hit 94%', [
                        ['Cold Start', '1.8 s'],
                        ['Warm Start', '0.4 s'],
                    ]),
                },
                {
                    renderId: CARD_3,
                    title: 'Release Quality Overview',
                    height: 180,
                    html: renderCardHtml('Release Health', 'Ready', [
                        ['Pass Rate', '99.8%'],
                        ['Frame Time', '8.2 ms'],
                    ]),
                },
            ],
        });

        // A short second turn flushes `state.turns`, stamping the seeded mounts onto Turn 1 in the live projection.
        await chat.send({ text: 'done' });
        await waitForMobile(
            () => chat.read(),
            (snapshot) =>
                isIdle(snapshot) &&
                snapshot.turns.some((turn) => (turn.htmlRenders?.length ?? 0) === 3),
        );

        await fixture.pair();
        await tapMobileCheck(serial, `session-row-${sessionId}`);
        await waitForCheck(serial, 'agent-chat');

        // Scroll Turn 1's HTML visual cards into the viewport (Turn 2 opened pinned at the bottom).
        await scrollTimelineTo(serial, `agent-chat-html-render-expand-${CARD_3}`);

        // Confirm the newest 2 cards render inline WebViews while the oldest card stays a lightweight placeholder.
        await waitForCheck(serial, `agent-chat-html-render-inline-webview-${CARD_3}`);
        await waitForCheck(serial, `agent-chat-html-render-inline-webview-${CARD_2}`);
        await waitForCheck(serial, `agent-chat-html-render-placeholder-${CARD_1}`);
        const nodes = await mobileSemantics(serial);
        if (hasCheck(nodes, `agent-chat-html-render-inline-webview-${CARD_1}`)) {
            throw new Error('Oldest HTML card exceeded the 2-slot active inline WebView cap');
        }
        await new Promise((resolve) => {
            setTimeout(resolve, SETTLE_WEBVIEW_PAINT_MS);
        });
        await capture(environment, 'html-render-inline', artifacts);

        // Open Card 3 in the fullscreen modal and confirm clean close back to the timeline.
        await tapMobileCheckByBounds(serial, `agent-chat-html-render-expand-${CARD_3}`, {
            viewport: 'conversation-view',
        });
        await waitForCheck(serial, 'agent-chat-html-render-modal');
        await waitForCheck(serial, 'agent-chat-html-render-webview');
        await new Promise((resolve) => {
            setTimeout(resolve, SETTLE_WEBVIEW_PAINT_MS);
        });
        await capture(environment, 'html-render-fullscreen', artifacts);

        await tapMobileCheck(serial, 'agent-chat-html-render-close');
        await waitForNoCheck(serial, 'agent-chat-html-render-modal');
        await finish(environment, artifacts, { status: 'passed' });
    } finally {
        await fixture.stop();
    }
}
