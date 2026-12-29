import type { SessionSignal } from '@caxri/protocol';
import { formatCpuPercent } from '@caxri/protocol';

import type { Translate } from '../../i18n';

interface SessionSignalLine {
    /**
     * The short accessible name of the row's glyph (`High CPU`, `Keychain request`).
     */
    label: string;
    /**
     * The full sentence the hover card and the row's accessible description show.
     */
    sentence: string;
}

export interface SessionSignalPresentation {
    browserAuth?: SessionSignalLine;
    heat?: SessionSignalLine;
    keychain?: SessionSignalLine;
}

/**
 * Whole minutes since `since`, at least one, so a fresh episode reads "for 1 min" rather than "for 0 min".
 */
function elapsedMinutes(since: number, now: number): number {
    return Math.max(1, Math.floor((now - since) / 60_000));
}

function browserAuthLabel(
    kind: NonNullable<SessionSignal['browserAuth']>['kind'],
    t: Translate,
): string {
    if (kind === 'approval') return t('primarySidebar.signal.browserAuth.label.approval');
    if (kind === 'login') return t('primarySidebar.signal.browserAuth.label.login');
    return t('primarySidebar.signal.browserAuth.label.open');
}

function browserAuthSentence(
    auth: NonNullable<SessionSignal['browserAuth']>,
    t: Translate,
): string {
    const label = browserAuthLabel(auth.kind, t);
    const target = auth.userCode
        ? t('primarySidebar.signal.browserAuth.targetWithCode', {
              host: auth.host,
              code: auth.userCode,
          })
        : auth.host;
    return auth.command
        ? t('primarySidebar.signal.browserAuth.sentenceWithCommand', {
              label,
              target,
              command: auth.command,
          })
        : t('primarySidebar.signal.browserAuth.sentence', { label, target });
}

/**
 * Whether a browser-open signal merits a row-level glyph in the Primary Sidebar. Plain opened web links (`open`) look
 * like clickable external-link buttons and rarely need follow-up, so they stay in the hover card and accessible
 * description instead of taking a row glyph.
 */
export function isRowBrowserAuthSignal(
    browserAuth: SessionSignal['browserAuth'],
): browserAuth is NonNullable<SessionSignal['browserAuth']> {
    return browserAuth !== undefined && browserAuth.kind !== 'open';
}

/**
 * Words for a Session's live signals: a Keychain dialog it raised (naming the command, so the user knows what they
 * would be allowing), a recent external browser open (login, approval, or web page), and a sustained CPU episode.
 */
export function sessionSignalPresentation(
    signal: SessionSignal | undefined,
    now: number,
    t: Translate,
): SessionSignalPresentation {
    const presentation: SessionSignalPresentation = {};
    if (signal?.keychainPrompt) {
        const { command } = signal.keychainPrompt;
        presentation.keychain = {
            label: t('primarySidebar.signal.keychain.label'),
            sentence: command
                ? t('primarySidebar.signal.keychain.sentence', { command })
                : t('primarySidebar.signal.keychain.sentenceUnknown'),
        };
    }
    if (signal?.browserAuth) {
        presentation.browserAuth = {
            label: browserAuthLabel(signal.browserAuth.kind, t),
            sentence: browserAuthSentence(signal.browserAuth, t),
        };
    }
    if (signal?.heat) {
        presentation.heat = {
            label: t('primarySidebar.signal.heat.label'),
            sentence: t('primarySidebar.signal.heat.sentence', {
                cpu: formatCpuPercent(signal.heat.cpuPercent),
                minutes: elapsedMinutes(signal.heat.since, now),
            }),
        };
    }
    return presentation;
}

/**
 * Row-level signal presentation for the Primary Sidebar: keeps actionable and resource signals (Keychain, browser
 * login/approval, high CPU) and omits plain opened links (`browserAuth.kind === 'open'`), which remain in the hover
 * card and accessible description.
 */
export function sessionRowSignalPresentation(
    signal: SessionSignal | undefined,
    now: number,
    t: Translate,
): SessionSignalPresentation {
    const presentation = sessionSignalPresentation(signal, now, t);
    if (!isRowBrowserAuthSignal(signal?.browserAuth)) delete presentation.browserAuth;
    return presentation;
}
