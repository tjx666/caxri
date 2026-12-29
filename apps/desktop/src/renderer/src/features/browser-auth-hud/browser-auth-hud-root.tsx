import { useEffect, useState } from 'react';

import type { BrowserAuthHudCard, BrowserAuthHudState } from '@desktop-shared/browser-auth-hud';

import { useTranslation } from '../../i18n';
import { AgentIdentityIcon } from '../../icons/agents/agent-identity-icon';
import { cn } from '../../lib/utilities';
import type { BrowserAuthBadgeTone } from './browser-auth-hud-copy';
import { formatBrowserAuthCardCopy } from './browser-auth-hud-copy';

const BADGE_CLASSES: Record<BrowserAuthBadgeTone, string> = {
    auth: 'browser-auth-hud-badge--auth',
    read: 'browser-auth-hud-badge--read',
    write: 'browser-auth-hud-badge--write',
};

function BrowserAuthCard({ card }: { card: BrowserAuthHudCard }) {
    const { t } = useTranslation();
    const copy = formatBrowserAuthCardCopy(card, t);
    return (
        <div
            className="browser-auth-hud-card flex flex-none flex-col justify-center px-4"
            data-browser-auth-card={card.kind}
            data-session-id={card.sessionId}
        >
            <div className="browser-auth-hud-header flex min-w-0 items-center">
                <span className="browser-auth-hud-icon flex flex-none items-center justify-center">
                    <AgentIdentityIcon identity={card.provider ?? 'shell'} size={22} />
                </span>
                <span className="browser-auth-hud-title min-w-0 flex-1 truncate font-semibold">
                    {copy.sessionTitle ?? copy.meta}
                </span>
                {copy.sessionTitle && (
                    <span className="browser-auth-hud-meta flex-none truncate text-right font-medium">
                        {copy.meta}
                    </span>
                )}
            </div>
            <div className="browser-auth-hud-body flex min-w-0 items-center">
                <span
                    className={cn(
                        'browser-auth-hud-badge flex-none leading-none font-semibold',
                        BADGE_CLASSES[copy.badgeTone],
                    )}
                >
                    {copy.badgeLabel}
                </span>
                <div className="browser-auth-hud-target flex min-w-0 flex-1 items-baseline gap-1.5 truncate font-semibold">
                    <span className="min-w-0 truncate">{copy.targetHost}</span>
                    {copy.codeValue ? (
                        <>
                            <span className="browser-auth-hud-separator flex-none">·</span>
                            <span className="browser-auth-hud-code-label flex-none font-medium">
                                {copy.codeLabel}
                            </span>
                            <span
                                className="browser-auth-hud-code-value flex-none font-mono font-semibold tabular-nums"
                                data-browser-auth-code="true"
                            >
                                {copy.codeValue}
                            </span>
                        </>
                    ) : (
                        copy.processName && (
                            <>
                                <span className="browser-auth-hud-separator flex-none">·</span>
                                <span
                                    className="browser-auth-hud-code-value flex-none font-mono font-semibold"
                                    data-browser-auth-process="true"
                                >
                                    {copy.processName}
                                </span>
                            </>
                        )
                    )}
                </div>
            </div>
            {copy.footer && (
                <div className="browser-auth-hud-footer min-w-0 truncate font-mono">
                    {copy.footer}
                </div>
            )}
        </div>
    );
}

/**
 * Floating, non-activating, click-through bottom-left panel rendering stacked cards for background browser opens (OAuth
 * device logins, approval pages, and external links).
 */
export function BrowserAuthHudRoot() {
    const { t } = useTranslation();
    const [state, setState] = useState<BrowserAuthHudState>({
        cards: [],
        hiddenCount: 0,
        isCursorNear: false,
    });

    useEffect(() => {
        let isActive = true;
        void globalThis.browserAuthHud
            .getState()
            .then((next) => {
                if (isActive) setState(next);
            })
            .catch(() => {});
        const unsubscribe = globalThis.browserAuthHud.onStateChanged((next) => {
            if (isActive) setState(next);
        });
        return () => {
            isActive = false;
            unsubscribe();
        };
    }, []);

    if (state.cards.length === 0) return null;
    const hiddenCount = state.hiddenCount ?? 0;

    return (
        <div
            className="browser-auth-hud-stack flex flex-col-reverse"
            data-browser-auth-hud="true"
            data-cursor-near={state.isCursorNear ? 'true' : 'false'}
        >
            {state.cards.map((card) => (
                <BrowserAuthCard card={card} key={card.id} />
            ))}
            {hiddenCount > 0 && (
                <div
                    className="browser-auth-hud-overflow flex flex-none items-center self-start font-medium"
                    data-browser-auth-overflow="true"
                >
                    {t('browserAuthHud.overflowMore', { count: hiddenCount })}
                </div>
            )}
        </div>
    );
}
