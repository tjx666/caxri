import type { AgentProvider } from '@caxri/protocol';
import { agentProviderCatalog, DEFAULT_SESSION_TITLE } from '@caxri/protocol';
import { pathBasename } from '@caxri/utils';
import type { BrowserAuthHudCard } from '@desktop-shared/browser-auth-hud';

import type { Translate } from '../../i18n';

export type BrowserAuthBadgeTone = 'auth' | 'read' | 'write';

export interface BrowserAuthCardCopy {
    badgeLabel: string;
    badgeTone: BrowserAuthBadgeTone;
    meta: string;
    sessionTitle?: string;
    targetHost: string;
    codeLabel?: string;
    codeValue?: string;
    footer: string;
}

const BADGE_BY_KIND: Record<
    BrowserAuthHudCard['kind'],
    {
        labelKey:
            | 'browserAuthHud.badge.approval'
            | 'browserAuthHud.badge.login'
            | 'browserAuthHud.badge.open';
        tone: BrowserAuthBadgeTone;
    }
> = {
    approval: { labelKey: 'browserAuthHud.badge.approval', tone: 'write' },
    login: { labelKey: 'browserAuthHud.badge.login', tone: 'auth' },
    open: { labelKey: 'browserAuthHud.badge.open', tone: 'read' },
};

function agentDisplayName(provider: string | undefined, t: Translate): string {
    if (!provider) return t('browserAuthHud.agent.shell');
    if (provider in agentProviderCatalog)
        return agentProviderCatalog[provider as AgentProvider].displayName;
    return provider;
}

/**
 * Formats one floating browser sign-in card into its four-element layout: agent + project metadata, action badge, host
 *
 * - Optional verification code, and shortened command footer.
 */
export function formatBrowserAuthCardCopy(
    card: BrowserAuthHudCard,
    t: Translate,
): BrowserAuthCardCopy {
    const badge = BADGE_BY_KIND[card.kind];
    const agent = agentDisplayName(card.provider, t);
    const projectLabel = card.projectTitle || (card.cwd ? pathBasename(card.cwd) : '');
    const meta = projectLabel ? `${agent} · ${projectLabel}` : agent;
    const sessionTitle =
        card.sessionTitle && card.sessionTitle !== DEFAULT_SESSION_TITLE
            ? card.sessionTitle
            : undefined;
    return {
        badgeLabel: t(badge.labelKey),
        badgeTone: badge.tone,
        meta,
        ...(sessionTitle && { sessionTitle }),
        targetHost: card.host,
        ...(card.userCode && {
            codeLabel: t('browserAuthHud.codeLabel'),
            codeValue: card.userCode,
        }),
        footer: card.command || card.cwd || card.host,
    };
}
