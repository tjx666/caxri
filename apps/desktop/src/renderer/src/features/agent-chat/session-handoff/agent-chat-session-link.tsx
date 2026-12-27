import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';

import { useTranslation } from '../../../i18n';
import { cn } from '../../../lib/utilities';
import { restoreAndOpenSession } from '../../session/session-archive-commands';
import { openSession } from '../../session/session-commands';

/**
 * A link to another Session inside Agent Chat. Active Sessions open directly; archived Sessions keep their "(archived)"
 * suffix while allowing click-to-restore-and-open, with a Tooltip and accessible name matching that action.
 */
export function AgentChatSessionLink({
    activeLabel,
    className,
    handoffTargetId,
    isArchived,
    layout = 'block',
    sessionId,
    title,
}: {
    activeLabel?: string;
    className?: string;
    handoffTargetId?: string;
    isArchived: boolean;
    /**
     * `block` truncates inside flex header rows; `inline` wraps naturally inside sentence copy.
     */
    layout?: 'block' | 'inline';
    sessionId: string;
    title: string;
}) {
    const { t } = useTranslation();
    const tooltip = isArchived ? t('agentChat.delegated.restoreAndOpen', { title }) : activeLabel;
    const text = isArchived ? t('agentChat.delegated.archived', { title }) : title;
    return (
        <Tooltip content={tooltip} disabled={!tooltip}>
            <Button
                aria-label={tooltip}
                className={cn(
                    layout === 'inline'
                        ? 'inline text-accent underline-offset-2'
                        : 'block min-w-0 truncate text-accent underline-offset-2',
                    className,
                )}
                data-agent-chat-handoff-target={handoffTargetId}
                size="inline"
                variant="link"
                onClick={() =>
                    isArchived ? restoreAndOpenSession(sessionId) : openSession(sessionId)
                }
            >
                {text}
            </Button>
        </Tooltip>
    );
}
