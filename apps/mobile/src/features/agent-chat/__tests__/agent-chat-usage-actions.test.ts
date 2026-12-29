import { describe, expect, it } from 'vitest';

import { translate } from '../../../i18n';
import {
    agentChatUsageActionBlockedReason,
    agentChatUsageGuardButtons,
    agentChatUsageLimitButtons,
} from '../agent-chat-usage-actions';

const AT = Date.parse('2026-10-19T12:00:00.000Z');

const summary = (buttons: ReturnType<typeof agentChatUsageLimitButtons>) =>
    buttons.map(({ action, isPrimary, label }) => ({
        action,
        isPrimary,
        label: translate(label),
    }));

describe('agentChatUsageLimitButtons', () => {
    it('leads with Continue with the other group model while the wait still runs', () => {
        const buttons = agentChatUsageLimitButtons(
            {
                autoContinue: { status: 'waiting', at: AT },
                switchModel: { model: 'claude-opus', displayName: 'Claude Opus' },
            },
            'turn-1',
        );
        expect(
            buttons.map(({ action, isPrimary, label, model, params }) => ({
                action,
                isPrimary,
                label: translate(label, params),
                model,
            })),
        ).toEqual([
            {
                action: 'continueWithModel',
                isPrimary: true,
                label: 'Continue with Claude Opus',
                model: 'claude-opus',
            },
            { action: 'continueNow', isPrimary: false, label: 'Continue now', model: undefined },
            { action: 'cancel', isPrimary: false, label: 'Cancel', model: undefined },
        ]);
    });

    it('offers the model switch without a wait, but not once superseded or continued elsewhere', () => {
        const switchModel = { model: 'claude-opus', displayName: 'Claude Opus' };
        expect(
            agentChatUsageLimitButtons({ switchModel }, 'turn-1').map(({ action }) => action),
        ).toEqual(['continueWithModel']);
        expect(agentChatUsageLimitButtons({ switchModel, superseded: true }, 'turn-1')).toEqual([]);
        expect(
            agentChatUsageLimitButtons(
                { switchModel, continuedIn: { sessionId: 'session-1', provider: 'codex' } },
                'turn-1',
            ),
        ).toEqual([]);
    });
    it('offers Continue now and Cancel while the Chat waits for its limit to reset', () => {
        expect(
            summary(
                agentChatUsageLimitButtons(
                    { autoContinue: { status: 'waiting', at: AT } },
                    'turn-1',
                ),
            ),
        ).toEqual([
            { action: 'continueNow', isPrimary: true, label: 'Continue now' },
            { action: 'cancel', isPrimary: false, label: 'Cancel' },
        ]);
    });

    it('offers Continue alone once the reset passed while the Chat could not continue', () => {
        expect(
            summary(agentChatUsageLimitButtons({ autoContinue: { status: 'missed' } }, 'turn-1')),
        ).toEqual([{ action: 'continueNow', isPrimary: true, label: 'Continue' }]);
    });

    it('offers nothing once the Chat continued, when it never waited, or without its turn', () => {
        expect(
            agentChatUsageLimitButtons({ autoContinue: { status: 'continued', at: AT } }, 'turn-1'),
        ).toEqual([]);
        expect(
            agentChatUsageLimitButtons(
                { autoContinue: { status: 'skipped', reason: 'resetTooFar' } },
                'turn-1',
            ),
        ).toEqual([]);
        expect(agentChatUsageLimitButtons({}, 'turn-1')).toEqual([]);
        expect(
            agentChatUsageLimitButtons({ autoContinue: { status: 'waiting', at: AT } }, undefined),
        ).toEqual([]);
    });
});

describe('agentChatUsageGuardButtons', () => {
    it('only switches models once the 5-hour group is used up', () => {
        const buttons = agentChatUsageGuardButtons(
            {
                window: 'session',
                switchModel: { model: 'claude-opus', displayName: 'Claude Opus' },
            },
            { generate: false, compactAndSwitch: false, switchOnly: true },
        );
        expect(
            buttons.map(({ action, isPrimary, label, model, params }) => ({
                action,
                isPrimary,
                label: translate(label, params),
                model,
            })),
        ).toEqual([
            {
                action: 'switchModel',
                isPrimary: true,
                label: 'Continue with Claude Opus',
                model: 'claude-opus',
            },
            {
                action: 'allowChatUsageGuard',
                isPrimary: false,
                label: 'Allow this Chat',
                model: undefined,
            },
            {
                action: 'bypassUsageGuard',
                isPrimary: false,
                label: 'Continue all',
                model: undefined,
            },
        ]);
    });
    it('leads a 5-hour guard with Compact and continue on the other group, worded for that group', () => {
        const buttons = agentChatUsageGuardButtons(
            {
                window: 'session',
                group: 'Gemini',
                switchModel: { model: 'claude-opus', displayName: 'Claude Opus' },
            },
            { generate: false, compactAndSwitch: true },
        );
        expect(
            buttons.map(({ action, isPrimary, label, model, params }) => ({
                action,
                isPrimary,
                label: translate(label, params),
                model,
            })),
        ).toEqual([
            {
                action: 'compactAndSwitch',
                isPrimary: true,
                label: 'Compact and continue with Claude Opus',
                model: 'claude-opus',
            },
            {
                action: 'allowChatUsageGuard',
                isPrimary: false,
                label: 'Allow this Chat',
                model: undefined,
            },
            {
                action: 'bypassUsageGuard',
                isPrimary: false,
                label: 'Continue all',
                model: undefined,
            },
        ]);
        expect(buttons[0]?.busyLabel && translate(buttons[0].busyLabel)).toBe('Compacting…');
        expect(
            translate(buttons[2]?.hint ?? 'chat.usageGuard.continueAll', buttons[2]?.params),
        ).toBe('Resumes all requests on Gemini until the 5-hour limit resets.');
    });
    it('leads with Generate hand-off while the hand-off is on offer, then Allow this Chat and Continue all', () => {
        expect(summary(agentChatUsageGuardButtons({}, { generate: true }))).toEqual([
            { action: 'generateHandoff', isPrimary: true, label: 'Generate hand-off' },
            { action: 'allowChatUsageGuard', isPrimary: false, label: 'Allow this Chat' },
            { action: 'bypassUsageGuard', isPrimary: false, label: 'Continue all' },
        ]);
    });

    it('differentiates Allow this Chat (secondary) from Continue all (outline)', () => {
        const buttons = agentChatUsageGuardButtons(
            { window: 'weekly', group: 'Sonnet' },
            { generate: false },
        );
        expect(buttons.map(({ action, variant }) => ({ action, variant }))).toEqual([
            { action: 'allowChatUsageGuard', variant: 'secondary' },
            { action: 'bypassUsageGuard', variant: 'outline' },
        ]);
        expect(
            translate(buttons[1]?.hint ?? 'chat.usageGuard.continueAll', buttons[1]?.params),
        ).toBe('Resumes all requests on Sonnet until the weekly limit resets.');
    });

    it('offers Cancel for the stopped turn that waits to continue, and never Continue now', () => {
        const guard = {
            autoContinue: { status: 'waiting', at: AT },
            autoContinueTurnId: 'turn-1',
        } as const;
        expect(summary(agentChatUsageGuardButtons(guard, { generate: false }))).toEqual([
            { action: 'cancel', isPrimary: false, label: 'Cancel' },
            { action: 'allowChatUsageGuard', isPrimary: false, label: 'Allow this Chat' },
            { action: 'bypassUsageGuard', isPrimary: false, label: 'Continue all' },
        ]);
        expect(
            agentChatUsageGuardButtons(
                { autoContinue: guard.autoContinue },
                { generate: false },
            ).map(({ action }) => action),
        ).toEqual(['allowChatUsageGuard', 'bypassUsageGuard']);
    });
});

describe('agentChatUsageActionBlockedReason', () => {
    it('needs reply access first, then a connection', () => {
        expect(
            agentChatUsageActionBlockedReason({ canSend: false, isConnected: false }, translate),
        ).toBe('Reply access is required to act on usage limits.');
        expect(
            agentChatUsageActionBlockedReason({ canSend: true, isConnected: false }, translate),
        ).toBe('Reconnect to act on usage limits.');
        expect(
            agentChatUsageActionBlockedReason({ canSend: true, isConnected: true }, translate),
        ).toBeUndefined();
    });
});
