import { HandHelping } from 'lucide-react';

import { TOOLTIP_STATE_OPEN_DELAY_MS } from '../../components/tooltip-positioning';
import { Tooltip } from '../../components/ui/tooltip';
import { useTranslation } from '../../i18n';
import { cn } from '../../lib/utilities';
import { useBotSessionMarker } from './hooks/use-bot-session-marker';

/**
 * The Workbench Session row's sign that Caxri Bot manages the Session: the same hand Caxri Bot's board and its Hand
 * Over button use. For a handed-over Agent conversation the label also warns what takes the Session back (typing into a
 * PTY Agent, sending or stopping in a Chat), which otherwise happens silently. Its own component, so a hand-over
 * re-renders this glyph rather than the whole row.
 */
export function BotSessionMarker({
    className,
    sessionId,
}: {
    className?: string;
    sessionId: string;
}) {
    const { t } = useTranslation();
    const marker = useBotSessionMarker(sessionId);
    if (marker === 'none') return null;
    const label = t(`caxriBot.sessionMarker.${marker}`);
    return (
        <Tooltip content={label} delay={TOOLTIP_STATE_OPEN_DELAY_MS}>
            <span
                role="img"
                aria-label={label}
                className={cn(
                    'bot-session-marker flex size-3.5 flex-none items-center justify-center text-muted',
                    className,
                )}
                data-bot-marker={marker}
            >
                <HandHelping aria-hidden="true" size={12} />
            </span>
        </Tooltip>
    );
}

/**
 * The Session hover card's line for Caxri Bot ownership, restating the takeover warning so keyboard and card readers
 * see what typing or sending in the Session will do without having to hover the small inline hand glyph.
 */
export function BotSessionCardRow({ sessionId }: { sessionId: string }) {
    const { t } = useTranslation();
    const marker = useBotSessionMarker(sessionId);
    if (marker === 'none') return null;
    const label = t(`caxriBot.sessionMarker.${marker}`);
    return (
        <p
            className={cn(
                'session-card-bot-marker mt-1 mb-0 flex min-w-0 items-start gap-1.5 text-[12px]',
                marker === 'managed' ? 'text-muted' : 'text-foreground',
            )}
            data-bot-marker={marker}
        >
            <HandHelping aria-hidden="true" className="mt-0.5 flex-none" size={12} />
            <span className="min-w-0 wrap-break-word">{label}</span>
        </p>
    );
}

/**
 * The same Caxri Bot ownership and takeover warning as plain text for the Session row's accessible description.
 */
export function BotSessionCardDescription({ sessionId }: { sessionId: string }) {
    const { t } = useTranslation();
    const marker = useBotSessionMarker(sessionId);
    if (marker === 'none') return null;
    return ` ${t('primarySidebar.card.sentence', {
        text: t(`caxriBot.sessionMarker.${marker}`),
    })}`;
}
