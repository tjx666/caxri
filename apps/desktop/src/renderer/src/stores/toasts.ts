import type { ReactNode } from 'react';
import { createElement } from 'react';

import type { CaxriErrorCode } from '@caxri/protocol';
import { errorMessage, isCaxriError, isServerBusy, terminalCapacityDetails } from '@caxri/protocol';
import type { ToastT } from 'sonner';
import { toast } from 'sonner';

import { ToastCopyLabel } from '../components/toast-copy-label';
import type { Translate, TranslationKey } from '../i18n';
import { translate } from '../i18n';
import { caxri } from '../lib/caxri';
import { useChromeLayoutStore } from './chrome-layout';
import type { NotificationType } from './notifications';
import {
    canMuteNotification,
    isNotificationMuted,
    isSilencedInZenMode,
    notificationTypes,
    recordNotification,
    syncNotificationSettings,
} from './notifications';
import type { ToastAction } from './toast-actions';
import { runToastAction, toastActionLabelKeys } from './toast-actions';
import { copyFeedbackKeyOf, isCopyToastAction } from './toast-copy-feedback';

const activeReminderToasts = new Map<string | number, NotificationType>();
const openReminderMenus = new Set<string | number>();

interface ReminderOptionsProperties {
    onMute: () => void;
    onOpenChange: (isOpen: boolean) => void;
}

/**
 * Presentation is installed by the outlet so the notification store never imports feature components.
 */
const presentation = {
    render: undefined as
        ((properties: ReminderOptionsProperties) => ToastT['description']) | undefined,
};

export function configureReminderPresentation(
    render: (properties: ReminderOptionsProperties) => ToastT['description'],
): () => void {
    presentation.render = render;
    return () => {
        if (presentation.render === render) presentation.render = undefined;
    };
}

/**
 * `info` states a fact, `success` confirms what the user asked for happened, `warning` says the feature still works but
 * on reduced terms and needs no immediate answer, and `error` says the thing the user wanted did not happen. The split
 * between the last two is load-bearing: calling a degradation `error` is a lie while the feature still runs, and
 * calling it `info` hides that it is still in force (DESIGN.md "Toasts").
 */
export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface ToastOptions {
    /**
     * Stable, opt-in classification for reminders that may be muted.
     */
    type?: NotificationType;
    projectId?: string;
    projectTitle?: string;
    /**
     * Success feedback is ephemeral unless explicitly retained; other kinds are retained by default.
     */
    history?: boolean;
    /**
     * Keeps a notification on screen until the user dismisses it. Reserved for events that already cost the user
     * something irreversible, an external write replacing an unsaved buffer, where a 4-second auto-dismiss can silently
     * take the only record of it away, and for a one-time disclosure of something Caxri keeps doing on the user's
     * behalf until they decide (the Claude 5-hour window keeper's default).
     */
    persist?: boolean;
    /**
     * Takes a `persist` notice away once its action succeeds, for an action that resolves what the notice reports (such
     * as restoring the discarded changes) and could not run a second time. A refused action keeps the notice.
     */
    dismissOnSuccess?: boolean;
    /**
     * Optional immediate follow-up rendered as a keyboard-accessible button. Carried as an identity plus plain data
     * rather than a callback, so the notification center can still offer it after this toast has expired.
     */
    action?: ToastAction;
    /**
     * A second, lesser follow-up rendered before `action`, such as "View details" beside "Stop". Sonner removes the
     * notification after it runs, so it suits a follow-up that moves the user elsewhere; the history keeps both.
     */
    secondaryAction?: ToastAction;
}

/**
 * Sonner's label for a follow-up: the visible word, plus a screen-reader name when the word alone is ambiguous.
 */
function toastButtonLabel(action: ToastAction): ReactNode {
    const idleLabel = translate(toastActionLabelKeys[action.id]);
    const feedbackKey = copyFeedbackKeyOf(action);
    // A copy follow-up acknowledges the click on the button itself (Copied, then back), so its label is stateful.
    const label = feedbackKey
        ? createElement(ToastCopyLabel, { feedbackKey, idleLabel })
        : idleLabel;
    if (!action.accessibleLabel) return label;
    return [
        createElement('span', { className: 'sr-only', key: 'accessible' }, action.accessibleLabel),
        createElement('span', { 'aria-hidden': true, 'key': 'visible' }, label),
    ];
}

/**
 * Runs a follow-up from a live toast. Even a four-second-old offer can already be stale: the Session it targets may
 * have been closed between the failure and the click, so the live button revalidates exactly like the history one.
 */
function didRunLiveToastAction(action: ToastAction): boolean {
    const reason = runToastAction(action);
    // Kept out of the history: the sentence only makes sense next to the click it answers, and on its own in the
    // notification center it would read as an event that happened by itself.
    if (reason) pushToast('error', reason, { history: false });
    return reason === undefined;
}

/**
 * Reads Sonner's active notifications without maintaining a second queue.
 */
export function getToasts(): ToastT[] {
    return toast.getToasts().filter((entry): entry is ToastT => !('dismiss' in entry));
}

/**
 * Retracts live notifications whose statement has stopped being true.
 *
 * A `persist` notice holds the screen until the user dismisses it, which is only honest while what it says still
 * describes reality. A notice that reports a condition the user can themselves undo ("restart to apply this setting",
 * where returning the setting to its launch value cancels the restart) would otherwise keep asserting a stale
 * instruction with no way for the surface that raised it to take it back. The history record deliberately stays: the
 * event did happen, and the center is a log rather than a live status.
 *
 * Matching on the message keeps callers free of Sonner ids, at the cost of requiring the caller to own a stable prefix.
 */
export function dismissToastsMatching(shouldDismiss: (message: string) => boolean): void {
    for (const entry of getToasts())
        if (typeof entry.title === 'string' && shouldDismiss(entry.title)) toast.dismiss(entry.id);
}

/**
 * Keeps command callers independent of rendering. Consecutive identical events update the live notification through
 * Sonner's id API; Sonner owns expiration, interaction pauses, and removal.
 */
export function pushToast(kind: ToastKind, message: string, options?: ToastOptions): void {
    const input = { kind, message, ...options };
    if (
        options?.history ??
        (kind !== 'success' || Boolean(options?.type) || Boolean(options?.persist))
    )
        recordNotification(input);
    if (isNotificationMuted(input)) return;
    if (useChromeLayoutStore.getState().zenMode && isSilencedInZenMode(input)) return;
    const active = getToasts();
    const activeIds = new Set(active.map((entry) => entry.id));
    for (const key of activeReminderToasts.keys()) {
        if (activeIds.has(key)) {
            continue;
        }

        activeReminderToasts.delete(key);
        openReminderMenus.delete(key);
    }
    const newest = active.at(-1);
    const type = canMuteNotification(input) ? options?.type : undefined;
    const id =
        newest?.type === kind &&
        newest.title === message &&
        activeReminderToasts.get(newest.id) === type
            ? newest.id
            : undefined;
    const toastId = toast[kind](message, {
        id,
        duration:
            options?.persist || (id !== undefined && openReminderMenus.has(id)) ? Infinity : 4_000,
        description: type
            ? presentation.render?.({
                  onMute: () => {
                      void muteNotification(type);
                  },
                  onOpenChange: (isOpen) => {
                      if (isOpen) openReminderMenus.add(toastId);
                      else openReminderMenus.delete(toastId);
                      // A portaled options menu is outside Sonner's hover boundary; hold its owner until the menu closes.
                      if (getToasts().some((entry) => entry.id === toastId))
                          toast[kind](message, {
                              id: toastId,
                              duration: isOpen ? Infinity : 4_000,
                          });
                  },
              })
            : undefined,
        action: options?.action && {
            label: toastButtonLabel(options.action),
            onClick: (event) => {
                // Sonner deletes the notification after an action unless the handler prevents it
                // (`sonner/dist/index.mjs`: `if (event.defaultPrevented) return;`). A `persist` notice is held until the
                // user dismisses it, so acting on it must not be the thing that takes it away: the GPU crash card's action
                // opens a confirmation the user can still cancel, and deleting the card first would leave Cancel with no
                // way back to the offer.
                // A copy follow-up is held for the same reason: removing the toast on click would take its `Copied`
                // acknowledgement away before it can be read. The normal timeout still ends it.
                if (options.persist || (options.action && isCopyToastAction(options.action)))
                    event.preventDefault();
                if (
                    options.action &&
                    didRunLiveToastAction(options.action) &&
                    options.dismissOnSuccess
                )
                    toast.dismiss(toastId);
            },
        },
        cancel: options?.secondaryAction && {
            label: toastButtonLabel(options.secondaryAction),
            onClick: () => {
                if (options.secondaryAction) didRunLiveToastAction(options.secondaryAction);
            },
        },
    });
    if (type) activeReminderToasts.set(toastId, type);
    else activeReminderToasts.delete(toastId);
}

/**
 * Commit the single preference before hiding anything, so failed writes never pretend to have muted reminders.
 */
export async function muteNotification(type: NotificationType): Promise<void> {
    await tryCommand(translate('toasts.muteFailed'), async () => {
        const result = await caxri.request('settings.patch', {
            changes: [{ key: notificationTypes[type].key, value: false }],
        });
        syncNotificationSettings(result.value);
        for (const [id, entryType] of activeReminderToasts) {
            if (entryType !== type) continue;
            toast.dismiss(id);
            activeReminderToasts.delete(id);
            openReminderMenus.delete(id);
        }
    });
}

/**
 * Dismisses one notification, or all notifications when no id is supplied.
 */
export function dismissToast(id?: number | string): void {
    toast.dismiss(id);
}

const errnoReasons: Partial<Record<string, TranslationKey>> = {
    ENOENT: 'toasts.failure.errno.ENOENT',
    ENOTDIR: 'toasts.failure.errno.ENOTDIR',
    EISDIR: 'toasts.failure.errno.EISDIR',
    EACCES: 'toasts.failure.errno.EACCES',
    EPERM: 'toasts.failure.errno.EPERM',
    ENOSPC: 'toasts.failure.errno.ENOSPC',
    EEXIST: 'toasts.failure.errno.EEXIST',
    EPIPE: 'toasts.failure.errno.EPIPE',
    ECONNREFUSED: 'toasts.failure.errno.ECONNREFUSED',
};

/**
 * Server messages whose `CaxriError` code alone would give a misleading localized reason: a binary file is readable, so
 * the `IO` reason "could not read or write the file" is wrong. Matched by text until the Server reports a structured
 * reason (https://github.com/tjx666/caxri/issues/1921).
 *
 * GitHub's `Head branch was modified` is the refusal `gh pr merge --match-head-commit` gets when the pull request
 * received a push after its Status row was drawn, the common reason a panel merge fails. The `GIT` reason "the Git
 * operation failed" hid that the remedy is simply to review the new commits and merge again.
 *
 * `Could not reach GitHub` is the Server's `UNAVAILABLE` merge failure after the network dropped `gh`; the code's "not
 * ready" reason would hide that retrying the merge is the remedy. The other `UNAVAILABLE` GitHub failures (an exhausted
 * API budget, a signed-out or missing `gh`) are named for the same reason: each has its own remedy, and none of them
 * means Caxri itself is still starting.
 */
const messageReasons: ReadonlyArray<readonly [RegExp, TranslationKey]> = [
    [/\bBinary files cannot be opened in the (?:diff )?editor\b/u, 'toasts.failure.binaryFile'],
    [/\bHead branch was modified\b/u, 'toasts.failure.pullRequestHeadMoved'],
    [/\bCould not reach GitHub\b/u, 'toasts.failure.githubUnreachable'],
    [/\bGitHub API rate limit reached\b/u, 'toasts.failure.githubRateLimited'],
    [/\bGitHub CLI is not (?:logged|signed) in\b/u, 'toasts.failure.githubSignedOut'],
    [/\bGitHub CLI is not available on PATH\b/u, 'toasts.failure.githubCliMissing'],
    /**
     * `session.suggestTitle` rejects these as `UNAVAILABLE`, whose generic reason reads "Caxri is not ready yet" and
     * sent users looking for a startup problem (issue #4221).
     */
    [
        /\bNot enough conversation to name this Session yet\b/u,
        'toasts.failure.titleNeedsConversation',
    ],
    [/\bThis Session has no Agent conversation to name\b/u, 'toasts.failure.titleNoAgent'],
    [/\bnames its own conversations\b/u, 'toasts.failure.titleAgentNamesItself'],
];

/**
 * The Server's `GIT` message for a merge GitHub refused for a reason no entry in {@link messageReasons} names, such as a
 * branch policy or a required check. GitHub's sentence is quoted in every locale: the localized `GIT` reason "the Git
 * operation failed" hid it behind Copy details, so a user whose merge worked on github.com could not see why Caxri's
 * did not, and the toast was gone before anyone copied it.
 */
const githubMergeRefusal = /\bGitHub refused the merge: (.+)$/su;

/**
 * Keeps a rejected filesystem path out of fallback copy while retaining the rest of an unknown reason. A lone `/name`
 * word is a slash command such as `/review`, not a path that can carry a directory or user name, so it stays readable.
 */
function redactAbsolutePaths(message: string): string {
    return message
        .replaceAll(/(['"])(?:file:\/\/\/|\/|[A-Za-z]:[\\/])[^'"]+\1/gu, 'a file')
        .replaceAll(/file:\/\/\/[^\s'",;)\]]+/gu, 'a file')
        .replaceAll(/(?<![A-Za-z0-9:/])\/(?![\w:.-]+(?:\s|$))[^\s'",;)\]]+/gu, 'a file')
        .replaceAll(/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s'",;)\]]+/gu, 'a file');
}

/**
 * A localized reason per `CaxriError` code, for a locale the Server's English messages are not written in.
 */
const caxriErrorReasons: Record<CaxriErrorCode, TranslationKey> = {
    VALIDATION: 'toasts.failure.code.VALIDATION',
    NOT_FOUND: 'toasts.failure.code.NOT_FOUND',
    PATH_DENIED: 'toasts.failure.code.PATH_DENIED',
    CAPACITY: 'toasts.failure.code.CAPACITY',
    UNAVAILABLE: 'toasts.failure.notReady',
    TIMEOUT: 'toasts.failure.timedOut',
    CANCELLED: 'toasts.failure.code.CANCELLED',
    CONFLICT: 'toasts.failure.code.CONFLICT',
    FORBIDDEN: 'toasts.failure.code.FORBIDDEN',
    IO: 'toasts.failure.code.IO',
    GIT: 'toasts.failure.code.GIT',
    USAGE_LIMITED: 'toasts.failure.code.USAGE_LIMITED',
    INTERNAL: 'toasts.failure.code.INTERNAL',
};

export interface FailureNotice {
    /**
     * The toast sentence: the caller's operation label plus a path-free reason, entirely in the active locale.
     */
    message: string;
    /**
     * The raw error text the sentence left out, offered through `Copy details` instead. Set only when the locale hid a
     * Server or exception message, so nothing a user could report is lost.
     */
    detail?: string;
}

/**
 * Preserves the caller's operation label and turns low-level failures into a path-free reason.
 *
 * The Server, Git, and the OS speak English. In English the message itself is the most specific reason and is shown
 * (paths and error enums removed). In any other locale quoting it would leave an English sentence inside a translated
 * toast, so the reason comes from the `CaxriError` code or the errno instead, and the raw text moves to
 * {@link FailureNotice.detail}.
 *
 * @param error Failure to describe.
 * @param label Short name of the action that failed.
 * @param t Components and hooks pass the `t` from `useTranslation()`; the `translate` default serves event handlers and
 *   stores, whose result is used immediately and never cached across a language switch.
 */
export function describeFailureNotice(error: unknown, label: string, t: Translate): FailureNotice {
    const rawMessage = errorMessage(error, '');
    const errorCode = (error as { code?: unknown } | null)?.code;
    const knownReason =
        (typeof errorCode === 'string' ? errnoReasons[errorCode] : undefined) ??
        errnoReasons[
            /\b(?:ENOENT|ENOTDIR|EISDIR|EACCES|EPERM|ENOSPC|EEXIST|EPIPE|ECONNREFUSED)\b/u.exec(
                rawMessage,
            )?.[0] ?? ''
        ] ??
        messageReasons.find(([pattern]) => pattern.test(rawMessage))?.[1];
    const fallback = t(
        isCaxriError(error) ? caxriErrorReasons[error.code] : 'toasts.failure.couldNotComplete',
    );
    // A full Terminal limit says how many are running and what frees one, in every locale, instead of a bare "limit".
    const terminalCapacity = terminalCapacityDetails(error);
    const isServerTextShown = t.locale === 'en';
    const mergeRefusal = githubMergeRefusal.exec(rawMessage)?.[1]?.trim();
    let reason: string;
    let detail: string | undefined;
    // Load shedding is a CAPACITY code too, but no limit the user can act on was reached: name it a busy Server.
    if (isServerBusy(error)) reason = t('toasts.failure.serverBusy');
    else if (terminalCapacity)
        reason = t(
            terminalCapacity.terminalLimit === 'global'
                ? 'toasts.failure.terminalLimit.global'
                : 'toasts.failure.terminalLimit.session',
            { limit: terminalCapacity.limit },
        );
    else if (knownReason) reason = t(knownReason);
    else if (mergeRefusal)
        reason = t('toasts.failure.githubMergeRefused', {
            reason: redactAbsolutePaths(mergeRefusal).replace(/[.。]$/u, ''),
        });
    else if (isServerTextShown)
        reason =
            redactAbsolutePaths(rawMessage)
                .replaceAll(
                    /\b(?:VALIDATION|NOT_FOUND|PATH_DENIED|CAPACITY|UNAVAILABLE|TIMEOUT|CANCELLED|CONFLICT|FORBIDDEN|IO|GIT|INTERNAL)\b:?\s*/gu,
                    '',
                )
                .replaceAll(/\bE[A-Z0-9]{2,}\b:?\s*/gu, '')
                .replaceAll(/\s+/gu, ' ')
                .trim() || fallback;
    else {
        reason = fallback;
        detail = rawMessage.trim() || undefined;
    }
    // Full-width marks count too: a translated label or reason already ends in Chinese punctuation. Only an English
    // Server message can lack one, so the appended mark is the English period.
    const sentence = /[.!?。！？]$/u.test(reason) ? reason : `${reason}.`;
    return {
        message: t('toasts.failure.withReason', {
            label: redactAbsolutePaths(label).replaceAll(/[.:!?。：！？\s]+$/gu, ''),
            reason: sentence,
        }),
        ...(detail !== undefined && { detail }),
    };
}

/**
 * The toast sentence of {@link describeFailureNotice}, for callers that raise their own toast without a details action.
 */
export function describeFailure(error: unknown, label: string, t: Translate): string {
    return describeFailureNotice(error, label, t).message;
}

/**
 * {@link describeFailure} with the label given as a translation key, translated by the same `t` that words the reason.
 */
export function describeFailureKey(error: unknown, key: TranslationKey, t: Translate): string {
    return describeFailure(error, t(key), t);
}

/**
 * A cancelled request is an expected outcome rather than a failure the user can act on, and often arrives when there is
 * no longer anywhere to show it: Main refuses queued Renderer work as soon as quit starts, and the Host client cancels
 * everything in flight when a lease is replaced or a connection is disposed. `shouldToastQueryError` applies the same
 * rule to reads; this keeps writes consistent with it. Exported so the Session-state write path (which reports its own
 * failures instead of going through `tryCommand`) applies the identical rule.
 */
export function isCancelledRequest(error: unknown): boolean {
    return isCaxriError(error) && error.code === 'CANCELLED';
}

export interface TryCommandOptions {
    /**
     * Re-reads the Server snapshot after the operation succeeds.
     */
    refresh?: () => Promise<void>;
    /**
     * Builds a recovery button that retains this failure's operation context.
     */
    recovery?: (error: unknown) => ToastAction;
}

/**
 * The single failure funnel for Renderer-initiated Server work: awaits `run`, optionally refreshes the workbench
 * snapshot, and turns any rejection into exactly one error toast. Replaces the `.catch(error => showMessage(error
 * instanceof Error ? error.message : '…'))` chain that used to be copy-pasted at every call site.
 */
export async function tryCommand<T>(
    label: string,
    run: () => Promise<T>,
    options: TryCommandOptions = {},
): Promise<T | undefined> {
    try {
        const result = await run();
        if (options.refresh) await options.refresh();
        return result;
    } catch (error) {
        if (!isCancelledRequest(error)) {
            const recovery = options.recovery?.(error);
            const notice = describeFailureNotice(error, label, translate);
            const copyDetails: ToastAction | undefined =
                notice.detail === undefined || recovery?.id === 'diagnostics.copyFailure'
                    ? undefined
                    : { id: 'diagnostics.copyFailure', params: { text: notice.detail } };
            pushToast('error', notice.message, {
                action: recovery
                    ? {
                          ...recovery,
                          accessibleLabel: `${translate(toastActionLabelKeys[recovery.id])} ${redactAbsolutePaths(label)}`,
                      }
                    : copyDetails,
                ...(recovery && copyDetails && { secondaryAction: copyDetails }),
            });
        }
        return undefined;
    }
}
