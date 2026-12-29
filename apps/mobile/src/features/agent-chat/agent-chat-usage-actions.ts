import { createContext } from 'react';

import type {
    AgentChatModelSwitchState,
    AgentChatUsageGuard,
    AgentChatUsageLimit,
} from '@caxri/protocol';

import type { Translate, TranslationKey } from '../../i18n';

/**
 * What a usage-limit or usage guard card can do: answer the Chat's wait for its limit to reset, the guard's Generate
 * hand-off, Allow this Chat, and Continue all, or continue on another quota group's model (issue #4339):
 * `continueWithModel` from a failed turn, `compactAndSwitch` from the 5-hour guard, `switchModel` from a 5-hour guard
 * whose group is used up. Each maps to one `mobile.agentChat.*` method.
 */
export type AgentChatUsageAction =
    | 'allowChatUsageGuard'
    | 'bypassUsageGuard'
    | 'cancel'
    | 'compactAndSwitch'
    | 'continueNow'
    | 'continueWithModel'
    | 'generateHandoff'
    | 'switchModel';

/**
 * One button on a usage card: the action, its label, and whether it is the card's one filled answer. `model` is the
 * model id a model switch requests; `params` fill the label and hint (`{{model}}`, `{{group}}`); `busyLabel` replaces
 * the label while the action is on its way.
 */
export interface AgentChatUsageButton {
    action: AgentChatUsageAction;
    busyLabel?: TranslationKey;
    hint?: TranslationKey;
    isPrimary: boolean;
    label: TranslationKey;
    model?: string;
    params?: { group?: string; model?: string };
    /**
     * Visual hierarchy of the button: `primary` for the recommended forward action, `secondary` for single-Chat
     * continuation, `outline` for quieter or broader-impact actions such as `Continue all` and `Cancel`.
     */
    variant?: 'outline' | 'primary' | 'secondary';
}

/**
 * The Chat a usage-limit card inside the timeline acts on, and why it cannot act right now. Provided by the Chat view
 * around its timeline; absent in a read-only timeline, whose cards show the failure without actions, as Desktop's task
 * tab does. `guardWindow` is the window of the usage guard holding the Chat, which words a wait the guard skipped.
 */
export const AgentChatUsageActionScope = createContext<
    | {
          blockedReason: string | undefined;
          guardWindow?: AgentChatUsageGuard['window'];
          modelSwitch?: AgentChatModelSwitchState;
          terminalId: string;
      }
    | undefined
>(undefined);

/**
 * Why this device cannot act on a usage limit right now, or `undefined` when it can. The actions decide how the Chat's
 * next turn runs, so they need what sending needs: reply access and a live connection.
 */
export const agentChatUsageActionBlockedReason = (
    { canSend, isConnected }: { canSend: boolean; isConnected: boolean },
    t: Translate,
): string | undefined => {
    if (!canSend) return t('chat.usageActions.access');
    if (!isConnected) return t('chat.usageActions.offline');
    return undefined;
};

/**
 * The usage-limit card's buttons, after Desktop's `AgentChatUsageLimitNotice`: Continue with {model} when Server Core
 * offers another quota group's model (issue #4339), then Continue now (or Continue, once the reset passed while the
 * Chat could not continue) and, while it still waits, Cancel. The model switch is the filled answer when offered, and
 * leaves once another Agent took the work over. Nothing for a Chat that already continued, or a notice without the turn
 * the wait belongs to.
 */
export const agentChatUsageLimitButtons = (
    usageLimit: Pick<
        AgentChatUsageLimit,
        'autoContinue' | 'continuedIn' | 'superseded' | 'switchModel'
    >,
    turnId: string | undefined,
): AgentChatUsageButton[] => {
    const status = usageLimit.autoContinue?.status;
    if (!turnId || status === 'continued' || usageLimit.superseded) return [];
    const { switchModel } = usageLimit;
    const switchButtons: AgentChatUsageButton[] =
        switchModel && !usageLimit.continuedIn
            ? [
                  {
                      action: 'continueWithModel',
                      hint: 'chat.usageLimit.continueWithModelHint',
                      isPrimary: true,
                      label: 'chat.usageLimit.continueWithModel',
                      model: switchModel.model,
                      params: { model: switchModel.displayName },
                  },
              ]
            : [];
    if (status !== 'waiting' && status !== 'missed') return switchButtons;
    const continueNow: AgentChatUsageButton = {
        action: 'continueNow',
        isPrimary: switchButtons.length === 0,
        label:
            status === 'waiting'
                ? 'chat.usageLimit.auto.continueNow'
                : 'chat.usageLimit.auto.continue',
    };
    if (status === 'missed') return [...switchButtons, continueNow];
    return [
        ...switchButtons,
        continueNow,
        {
            action: 'cancel',
            hint: 'chat.usageLimit.auto.cancelHint',
            isPrimary: false,
            label: 'chat.usageLimit.auto.cancel',
        },
    ];
};

/**
 * The usage guard card's buttons, after Desktop's `AgentChatUsageGuardCard`: Generate hand-off while the account's one
 * hand-off is on offer, or, for a 5-hour guard (issue #4339), Compact and continue with {model} on another quota
 * group's model, or Continue with {model} once the group is used up and nothing is left to compact with
 * (`agentChatUsageGuardOffer`); Cancel while the turn the guard stopped waits to continue on its own (nothing can
 * continue now while the guard holds), Allow this Chat, and Continue all. The offered way forward is the one filled
 * answer; bypass actions spend the kept budget, so they never are.
 */
export const agentChatUsageGuardButtons = (
    guard: Pick<
        AgentChatUsageGuard,
        'autoContinue' | 'autoContinueTurnId' | 'group' | 'switchModel'
    > & {
        window?: AgentChatUsageGuard['window'];
    },
    offer: { compactAndSwitch?: boolean; generate: boolean; switchOnly?: boolean },
): AgentChatUsageButton[] => [
    ...(offer.switchOnly && guard.switchModel
        ? [
              {
                  action: 'switchModel',
                  hint: 'chat.usageLimit.continueWithModelHint',
                  isPrimary: true,
                  label: 'chat.usageLimit.continueWithModel',
                  model: guard.switchModel.model,
                  params: { model: guard.switchModel.displayName },
              } as const,
          ]
        : []),
    ...(offer.compactAndSwitch && guard.switchModel
        ? [
              {
                  action: 'compactAndSwitch',
                  busyLabel: 'chat.usageGuard.compacting',
                  hint: 'chat.usageGuard.compactAndSwitchHint',
                  isPrimary: true,
                  label: 'chat.usageGuard.compactAndSwitch',
                  model: guard.switchModel.model,
                  params: { model: guard.switchModel.displayName },
              } as const,
          ]
        : []),
    ...(offer.generate
        ? [
              {
                  action: 'generateHandoff',
                  hint: 'chat.usageGuard.generateHint',
                  isPrimary: true,
                  label: 'chat.usageGuard.generate',
              } as const,
          ]
        : []),
    ...(guard.autoContinue?.status === 'waiting' && guard.autoContinueTurnId
        ? [
              {
                  action: 'cancel',
                  hint: 'chat.usageLimit.auto.cancelHint',
                  isPrimary: false,
                  label: 'chat.usageLimit.auto.cancel',
              } as const,
          ]
        : []),
    {
        action: 'allowChatUsageGuard',
        hint: 'chat.usageGuard.allowChatHint',
        isPrimary: false,
        label: 'chat.usageGuard.allowChat',
        variant: 'secondary',
    },
    {
        action: 'bypassUsageGuard',
        hint:
            guard.window === 'session'
                ? 'chat.usageGuard.continueAllSessionHint'
                : guard.group !== undefined
                  ? 'chat.usageGuard.continueAllGroupWeeklyHint'
                  : 'chat.usageGuard.continueAllHint',
        isPrimary: false,
        label: 'chat.usageGuard.continueAll',
        ...(guard.group && { params: { group: guard.group } }),
        variant: 'outline',
    },
];

/**
 * Each action's suffix on its button's `testID`, in the lowercase kebab-case Android Acceptance requires of check ids.
 */
export const AGENT_CHAT_USAGE_ACTION_IDS = {
    allowChatUsageGuard: 'allow-chat',
    bypassUsageGuard: 'continue-anyway',
    cancel: 'cancel',
    compactAndSwitch: 'compact-and-switch',
    continueNow: 'continue-now',
    continueWithModel: 'continue-with-model',
    generateHandoff: 'generate-handoff',
    switchModel: 'switch-model',
} as const satisfies Record<AgentChatUsageAction, string>;

/**
 * The toast an action shows when the Server refuses it, in Desktop's words.
 */
export const AGENT_CHAT_USAGE_ACTION_FAILURES = {
    allowChatUsageGuard: 'chat.usageGuard.continueAnywayFailed',
    bypassUsageGuard: 'chat.usageGuard.continueAnywayFailed',
    cancel: 'chat.usageLimit.auto.cancelFailed',
    compactAndSwitch: 'chat.usageGuard.compactAndSwitchFailed',
    continueNow: 'chat.usageLimit.auto.continueFailed',
    continueWithModel: 'chat.usageLimit.continueWithModelFailed',
    generateHandoff: 'chat.usageGuard.generateFailed',
    switchModel: 'chat.usageLimit.continueWithModelFailed',
} as const satisfies Record<AgentChatUsageAction, TranslationKey>;
