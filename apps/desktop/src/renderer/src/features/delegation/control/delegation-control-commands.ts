import { isCaxriError } from '@caxri/protocol';

import type { TranslationKey } from '../../../i18n';
import { translate } from '../../../i18n';
import { caxri } from '../../../lib/caxri';
import { isQueryMethod, queryClient } from '../../../queries/client';
import { describeFailure, isCancelledRequest, pushToast } from '../../../stores/toasts';

const STEER_REFUSAL_KEYS: Partial<Record<string, TranslationKey>> = {
    not_running: 'delegation.origin.steerReason.not_running',
    waiting: 'delegation.origin.steerReason.waiting',
    not_chat: 'delegation.origin.steerReason.not_chat',
    human_intervened: 'delegation.origin.steerReason.human_intervened',
    launch_replaced: 'delegation.origin.steerReason.launch_replaced',
    turn_changed: 'delegation.origin.steerReason.turn_changed',
    not_steerable: 'delegation.origin.steerReason.not_steerable',
    delivery_unknown: 'delegation.origin.steerReason.delivery_unknown',
};

function steerRefusalText(error: unknown): string | undefined {
    if (!isCaxriError(error)) return undefined;
    const reason = (error.details as { reason?: unknown } | undefined)?.reason;
    const key = typeof reason === 'string' ? STEER_REFUSAL_KEYS[reason] : undefined;
    return key ? translate(key) : undefined;
}

/**
 * Steers a running delegated Chat turn without taking over the Session (`agent.delegation.steer`). Returns
 * `'delivered'` when the provider confirmed delivery; on refusal or failure shows one error toast and returns
 * `'failed'` so the caller keeps the user's text.
 */
export async function steerDelegatedTask(
    delegationId: string,
    text: string,
): Promise<'delivered' | 'failed'> {
    try {
        await caxri.request('agent.delegation.steer', { delegationId, text });
        return 'delivered';
    } catch (error) {
        if (!isCancelledRequest(error)) {
            const label = translate('delegation.origin.steerFailed');
            pushToast('error', steerRefusalText(error) ?? describeFailure(error, label, translate));
        }
        return 'failed';
    }
}

/**
 * Permanently detaches a delegated or consult Session to a top-level Session after confirmation
 * (`agent.delegation.detach`). One-way: ends parent waiting, disables hand-back, and moves the Session to top-level.
 */
export async function detachDelegatedSession(
    sessionId: string,
    parentTitle?: string,
): Promise<void> {
    const confirmed = await caxri.window.showConfirm({
        title: translate('delegation.detach.confirmTitle'),
        message: parentTitle
            ? translate('delegation.detach.confirmMessageWithParent', { title: parentTitle })
            : translate('delegation.detach.confirmMessage'),
        confirmLabel: translate('delegation.detach.confirmAction'),
        cancelLabel: translate('common.cancel'),
    });
    if (!confirmed) return;
    try {
        await caxri.request('agent.delegation.detach', { sessionId });
        await queryClient.invalidateQueries({
            predicate: (query) =>
                isQueryMethod(query.queryKey, 'agent.delegation.sessions') ||
                isQueryMethod(query.queryKey, 'agent.delegation.statuses') ||
                isQueryMethod(query.queryKey, 'agent.delegation.attention'),
        });
    } catch (error) {
        if (!isCancelledRequest(error)) {
            pushToast(
                'error',
                describeFailure(error, translate('delegation.detach.failed'), translate),
            );
        }
    }
}
