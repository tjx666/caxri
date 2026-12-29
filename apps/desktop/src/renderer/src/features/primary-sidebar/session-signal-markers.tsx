import { ExternalLink, Flame, GlobeLock, KeyRound } from 'lucide-react';

import { TOOLTIP_STATE_OPEN_DELAY_MS } from '../../components/tooltip-positioning';
import { Tooltip } from '../../components/ui/tooltip';
import { useClockTick } from '../../hooks/use-clock-tick';
import { useTranslation } from '../../i18n';
import { cn } from '../../lib/utilities';
import { useSessionSignal } from './hooks/use-session-signal';
import { sessionRowSignalPresentation, sessionSignalPresentation } from './session-signal';

/**
 * The row's live signal glyphs, sitting right after the Session title so pointer hover never swaps them under the
 * cursor for the right-edge Pin/Archive cluster. Each glyph carries its own Tooltip with the full signal sentence, and
 * plain opened links (`browserAuth.kind === 'open'`) stay in the hover card instead of rendering an action-like
 * external-link icon on the row. Its own component, so a signal change re-renders only this glyph rather than the whole
 * row.
 */
export function SessionSignalMarkers({
    className,
    sessionId,
}: {
    className?: string;
    sessionId: string;
}) {
    const { t } = useTranslation();
    const signal = useSessionSignal(sessionId);
    // Only subscribe to the minute clock while a heat signal is active so idle rows pay zero timer cost.
    const now = useClockTick('minute', signal?.heat !== undefined);
    const { browserAuth, heat, keychain } = sessionRowSignalPresentation(signal, now, t);
    if (!keychain && !browserAuth && !heat) return null;
    return (
        <span className={cn('session-signal-markers flex flex-none items-center gap-1', className)}>
            {keychain && (
                <Tooltip content={keychain.sentence} delay={TOOLTIP_STATE_OPEN_DELAY_MS}>
                    <span
                        role="img"
                        aria-label={keychain.label}
                        className="flex size-3.5 items-center justify-center text-foreground"
                        data-session-signal="keychain"
                    >
                        <KeyRound aria-hidden="true" size={12} />
                    </span>
                </Tooltip>
            )}
            {browserAuth && (
                <Tooltip content={browserAuth.sentence} delay={TOOLTIP_STATE_OPEN_DELAY_MS}>
                    <span
                        role="img"
                        aria-label={browserAuth.label}
                        className="flex size-3.5 items-center justify-center text-foreground"
                        data-session-signal="browser-auth"
                    >
                        <GlobeLock aria-hidden="true" size={12} />
                    </span>
                </Tooltip>
            )}
            {heat && (
                <Tooltip content={heat.sentence} delay={TOOLTIP_STATE_OPEN_DELAY_MS}>
                    <span
                        role="img"
                        aria-label={heat.label}
                        className="flex size-3.5 items-center justify-center text-muted"
                        data-session-signal="heat"
                    >
                        <Flame aria-hidden="true" size={12} />
                    </span>
                </Tooltip>
            )}
        </span>
    );
}

/**
 * The hover card's lines for the same signals: the command asking for Keychain access, and how long the Session has run
 * hot. Mounted only while the card is open, so the minute clock runs only then.
 */
export function SessionCardSignals({ sessionId }: { sessionId: string }) {
    const { t } = useTranslation();
    const signal = useSessionSignal(sessionId);
    const now = useClockTick('minute', signal !== undefined);
    const { browserAuth, heat, keychain } = sessionSignalPresentation(signal, now, t);
    const isBrowserOpen = signal?.browserAuth?.kind === 'open';
    const BrowserAuthGlyph = isBrowserOpen ? ExternalLink : GlobeLock;
    return (
        <>
            {keychain && (
                <p
                    className="session-card-keychain mt-1 mb-0 flex min-w-0 items-start gap-1.5 text-[12px] text-foreground"
                    data-session-signal="keychain"
                >
                    <KeyRound aria-hidden="true" className="mt-0.5 flex-none" size={12} />
                    <span className="line-clamp-3 min-w-0 break-words">{keychain.sentence}</span>
                </p>
            )}
            {browserAuth && (
                <p
                    className={cn(
                        'session-card-browser-auth mt-1 mb-0 flex min-w-0 items-start gap-1.5 text-[12px]',
                        isBrowserOpen ? 'text-muted' : 'text-foreground',
                    )}
                    data-session-signal="browser-auth"
                >
                    <BrowserAuthGlyph aria-hidden="true" className="mt-0.5 flex-none" size={12} />
                    <span className="line-clamp-3 min-w-0 break-words">{browserAuth.sentence}</span>
                </p>
            )}
            {heat && (
                <p
                    className="session-card-heat mt-1 mb-0 flex min-w-0 items-center gap-1.5 text-[12px] text-muted tabular-nums"
                    data-session-signal="heat"
                >
                    <Flame aria-hidden="true" className="flex-none" size={12} />
                    <span className="min-w-0 truncate">{heat.sentence}</span>
                </p>
            )}
        </>
    );
}

/**
 * The same sentences as plain text for the row's accessible description.
 */
export function SessionSignalDescription({ sessionId }: { sessionId: string }) {
    const { t } = useTranslation();
    const signal = useSessionSignal(sessionId);
    const now = useClockTick('minute', signal !== undefined);
    const { browserAuth, heat, keychain } = sessionSignalPresentation(signal, now, t);
    const sentences = [keychain, browserAuth, heat].flatMap((line) =>
        line ? [t('primarySidebar.card.sentence', { text: line.sentence })] : [],
    );
    return sentences.length > 0 ? ` ${sentences.join(' ')}` : null;
}
