import { useTranslation } from '../../../../i18n';
import { AgentChatSessionLink } from '../../session-handoff/agent-chat-session-link';

/**
 * The parent Session's name inside an origin row's sentence ("Delegated by <name>", "Started from <name>"). The name is
 * the way back, so the row names the parent once instead of repeating it in a separate "Back to" link. An archived
 * parent keeps its "(archived)" suffix and restores and opens on click.
 */
export function AgentChatOriginParentLink({
    isArchived,
    parentId,
    title,
}: {
    isArchived: boolean;
    parentId: string;
    title: string;
}) {
    const { t } = useTranslation();
    return (
        <AgentChatSessionLink
            activeLabel={t('delegation.origin.back', { title })}
            className="text-xs"
            isArchived={isArchived}
            layout="inline"
            sessionId={parentId}
            title={title}
        />
    );
}
