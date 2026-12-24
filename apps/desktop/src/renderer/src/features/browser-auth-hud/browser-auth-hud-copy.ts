import type { AgentProvider } from '@caxri/protocol';
import { agentProviderCatalog } from '@caxri/protocol';
import type { BrowserAuthHudCard } from '@desktop-shared/browser-auth-hud';

import type { Translate } from '../../i18n';

export type BrowserAuthBadgeTone = 'auth' | 'read' | 'write';

export interface BrowserAuthCardCopy {
    badgeLabel: string;
    badgeTone: BrowserAuthBadgeTone;
    meta: string;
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
 * Formats one floating Browser Auth HUD card into the four-element layout matching the reference helper card: agent +
 * project metadata, action badge, host + optional human verification code, and shortened command footer.
 */
export function formatBrowserAuthCardCopy(
    card: BrowserAuthHudCard,
    t: Translate,
): BrowserAuthCardCopy {
    const badge = BADGE_BY_KIND[card.kind];
    const agent = agentDisplayName(card.provider, t);
    const meta = card.projectTitle
        ? `${agent} · ${card.projectTitle}`
        : card.cwd
          ? `${agent} · ${card.cwd}`
          : agent;
    return {
        badgeLabel: t(badge.labelKey),
        badgeTone: badge.tone,
        meta,
        targetHost: card.host,
        ...(card.userCode && {
            codeLabel: t('browserAuthHud.codeLabel'),
            codeValue: card.userCode,
        }),
        footer: card.command || card.cwd || card.host,
    };
}
