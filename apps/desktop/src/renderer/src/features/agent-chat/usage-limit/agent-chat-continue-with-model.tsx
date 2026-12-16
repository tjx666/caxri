import { useState } from 'react';

import type { AgentChatModelSwitch } from '@caxri/protocol';

import { Button } from '../../../components/ui/button';
import { Spinner } from '../../../components/ui/spinner';
import { Tooltip } from '../../../components/ui/tooltip';
import { useTranslation } from '../../../i18n';
import { continueAgentChatWithModel } from './agent-chat-usage-limit-commands';

/**
 * The usage cards' way forward on another quota group's model of the same provider (issue #4339), as the card's filled
 * primary action. On a turn a used-up group failed (`via: { turnId }`), or on the 5-hour guard card once the group is
 * used up (`via: 'switch'`), it reads "Continue with {model}"; on the 5-hour guard card with budget left to compact
 * (`via: 'compact'`) it reads "Compact and continue with {model}" and shows "Compacting…" while the request is on its
 * way, since compaction runs on the current model before the switch.
 */
export function AgentChatContinueWithModel({
    switchModel,
    terminalId,
    via,
}: {
    switchModel: AgentChatModelSwitch;
    terminalId: string;
    via: 'compact' | 'switch' | { turnId: string };
}) {
    const { t } = useTranslation();
    const [isPending, setPending] = useState(false);
    const isCompact = via === 'compact';
    const model = switchModel.displayName;
    const run = (): void => {
        if (isPending) return;
        setPending(true);
        void continueAgentChatWithModel(terminalId, switchModel.model, via).finally(() =>
            setPending(false),
        );
    };
    let label = t('agentChat.usageLimit.continueWithModel', { model });
    if (isCompact)
        label = isPending
            ? t('agentChat.usageGuard.compacting')
            : t('agentChat.usageGuard.compactAndSwitch', { model });
    return (
        <Tooltip
            content={t(
                isCompact
                    ? 'agentChat.usageGuard.compactAndSwitchTooltip'
                    : 'agentChat.usageLimit.continueWithModelTooltip',
                { model },
            )}
        >
            <Button
                aria-disabled={isPending || undefined}
                className="min-h-6 gap-1.5 px-2 text-[12px]"
                data-agent-chat-continue-with-model={isCompact ? 'compact' : 'switch'}
                size="sm"
                variant="default"
                onClick={run}
            >
                {isPending && <Spinner className="size-3.5" role="presentation" />}
                {label}
            </Button>
        </Tooltip>
    );
}
