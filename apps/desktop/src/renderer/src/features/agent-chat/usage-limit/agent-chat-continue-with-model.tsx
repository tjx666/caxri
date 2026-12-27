import { useState } from 'react';

import type { AgentChatModelSwitch, AgentChatModelSwitchState } from '@caxri/protocol';

import { Button } from '../../../components/ui/button';
import { Spinner } from '../../../components/ui/spinner';
import { Tooltip } from '../../../components/ui/tooltip';
import { useTranslation } from '../../../i18n';
import { continueAgentChatWithModel } from './agent-chat-usage-limit-commands';

/**
 * The usage cards' way forward on another quota group's model of the same provider (issue #4339), as the card's filled
 * primary action. On a turn a used-up group failed (`via: { turnId }`), or on the 5-hour guard card once the group is
 * used up (`via: 'switch'`), it reads "Continue with {model}"; on the 5-hour guard card with budget left to compact
 * (`via: 'compact'`) it reads "Compact and continue with {model}". Progress comes from Server Core's
 * `snapshot.modelSwitch` when present so switching phases stay accurate across reconnects and avoid duplicate
 * "Compacting…" labels when the activity bar already shows compaction.
 */
export function AgentChatContinueWithModel({
    hideCompactingLabel = false,
    modelSwitch,
    switchModel,
    terminalId,
    via,
}: {
    /**
     * Suppresses repeating "Compacting…" when the activity bar above this card already announces compaction.
     */
    hideCompactingLabel?: boolean;
    modelSwitch?: AgentChatModelSwitchState;
    switchModel: AgentChatModelSwitch;
    terminalId: string;
    via: 'compact' | 'switch' | { turnId: string };
}) {
    const { t } = useTranslation();
    const [isPending, setPending] = useState(false);
    const isCompact = via === 'compact';
    const isBusy = isPending || modelSwitch !== undefined;
    const model = modelSwitch?.targetModelLabel ?? switchModel.displayName;
    const run = (): void => {
        if (isBusy) return;
        setPending(true);
        void continueAgentChatWithModel(terminalId, switchModel.model, via).finally(() =>
            setPending(false),
        );
    };
    let label = t('agentChat.usageLimit.continueWithModel', { model: switchModel.displayName });
    if (modelSwitch?.phase === 'switching') {
        label = t('agentChat.usageGuard.switchingTo', { model });
    } else if (modelSwitch?.phase === 'compacting' || (isCompact && isPending)) {
        label = hideCompactingLabel
            ? t('agentChat.usageGuard.waitingToSwitch', { model })
            : t('agentChat.usageGuard.compacting');
    } else if (isCompact) {
        label = t('agentChat.usageGuard.compactAndSwitch', { model: switchModel.displayName });
    }
    return (
        <Tooltip
            content={t(
                isCompact
                    ? 'agentChat.usageGuard.compactAndSwitchTooltip'
                    : 'agentChat.usageLimit.continueWithModelTooltip',
                { model: switchModel.displayName },
            )}
        >
            <Button
                aria-disabled={isBusy || undefined}
                className="min-h-6 gap-1.5 px-2 text-[12px]"
                data-agent-chat-continue-with-model={isCompact ? 'compact' : 'switch'}
                size="sm"
                variant="default"
                onClick={run}
            >
                {isBusy && <Spinner className="size-3.5" role="presentation" />}
                {label}
            </Button>
        </Tooltip>
    );
}
