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
    processName?: string;
    footer?: string;
}

const BADGE_BY_KIND: Record<
    BrowserAuthHudCard['kind'],
    {
        labelKey:
            | 'browserAuthHud.badge.approval'
            | 'browserAuthHud.badge.keychain'
            | 'browserAuthHud.badge.login'
            | 'browserAuthHud.badge.open';
        tone: BrowserAuthBadgeTone;
    }
> = {
    approval: { labelKey: 'browserAuthHud.badge.approval', tone: 'write' },
    keychain: { labelKey: 'browserAuthHud.badge.keychain', tone: 'write' },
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
 * Formats one floating attribution card into its layout: agent + project metadata, action badge, target (host with
 * optional verification code, or macOS Keychain with optional executable), and optional shortened command footer. Omits
 * the footer when no command (or working directory for browser opens) is present instead of repeating the target.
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
    const trimmedCommand = card.command.trim();
    if (card.kind === 'keychain') {
        const keychainTarget = t('browserAuthHud.keychainTarget');
        const trimmedExecutable = card.executable?.trim();
        const processName =
            trimmedExecutable !== undefined && trimmedExecutable.length > 0
                ? trimmedExecutable
                : undefined;
        const footer = trimmedCommand.length > 0 ? trimmedCommand : undefined;
        return {
            badgeLabel: t(badge.labelKey),
            badgeTone: badge.tone,
            meta,
            ...(sessionTitle && { sessionTitle }),
            targetHost: keychainTarget,
            ...(processName && { processName }),
            ...(footer && { footer }),
        };
    }
    const host = card.host ?? '';
    const trimmedCwd = card.cwd.trim();
    const footer = trimmedCommand || trimmedCwd || undefined;
    return {
        badgeLabel: t(badge.labelKey),
        badgeTone: badge.tone,
        meta,
        ...(sessionTitle && { sessionTitle }),
        targetHost: host,
        ...(card.userCode && {
            codeLabel: t('browserAuthHud.codeLabel'),
            codeValue: card.userCode,
        }),
        ...(footer && { footer }),
    };
}
