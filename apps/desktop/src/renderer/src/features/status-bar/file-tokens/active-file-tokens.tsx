import { StructuredTooltip } from '../../../components/structured-tooltip';
import { useTranslation } from '../../../i18n';
import { useWorkbenchStore } from '../../../stores/workbench';
import { sessionAgentTerminal } from '../../session/session-agent-terminal';
import { StatusInfo } from '../status-info';
import { StatusItem } from '../status-item';
import {
    defaultFileTokenEncoding,
    resolveFileTokenEncoding,
    useFileTokenEncodingStore,
} from './file-token-encoding-store';
import {
    fileTokenAriaLabel,
    fileTokenChipLabel,
    fileTokenTooltipData,
    skippedFileTokenTooltipData,
} from './file-token-label';
import { useFileTokenCount } from './use-file-token-count';

/**
 * Live offline token count for the active editor file (and selection when present). Sits to the left of the cursor and
 * language chips so async Worker updates and selection changes never shift them. Defaults to the Session's primary
 * Agent encoding and toggles between Claude and OpenAI on click.
 */
export function ActiveFileTokens({
    path,
    sessionId,
    workbenchRootProjectId,
}: {
    path: string;
    sessionId: string;
    workbenchRootProjectId: string;
}) {
    const { t } = useTranslation();
    const primaryAgentKind = useWorkbenchStore((state) => {
        const bootstrap = state.bootstrap;
        const session = bootstrap?.sessions.find((item) => item.id === sessionId);
        if (!bootstrap || !session) return;
        return sessionAgentTerminal(session, bootstrap.terminals)?.kind;
    });
    const preferredEncoding = useFileTokenEncodingStore((state) => state.preferredEncoding);
    const reading = useFileTokenCount(sessionId, path, workbenchRootProjectId);
    if (!reading) return null;
    if (reading.status === 'skipped') {
        const tooltip = skippedFileTokenTooltipData({ ...reading, t });
        return (
            <StatusInfo
                ariaLabel={t('statusBar.file.tokens.skippedAriaLabel')}
                className="statusbar-tokens text-muted"
                focusable
                title={<StructuredTooltip {...tooltip} />}
            >
                {t('statusBar.file.tokens.skippedChip')}
            </StatusInfo>
        );
    }
    const sessionDefault = defaultFileTokenEncoding(primaryAgentKind);
    const activeEncoding = resolveFileTokenEncoding(preferredEncoding, primaryAgentKind);
    const isManualOverride = preferredEncoding !== null && activeEncoding !== sessionDefault;
    const chipLabel = fileTokenChipLabel({
        activeEncoding,
        isManualOverride,
        isSelectionPending: reading.isSelectionPending,
        selected: reading.selectedCounts?.[activeEncoding],
        t,
        total: reading.counts[activeEncoding],
    });
    const tooltip = fileTokenTooltipData({ activeEncoding, ...reading, t });
    const ariaLabel = fileTokenAriaLabel({ activeEncoding, ...reading, t });
    return (
        <StatusItem
            ariaLabel={ariaLabel}
            className="statusbar-tokens"
            title={<StructuredTooltip {...tooltip} />}
            onClick={() =>
                useFileTokenEncodingStore.getState().toggleEncoding(activeEncoding, sessionDefault)
            }
        >
            {chipLabel}
        </StatusItem>
    );
}
