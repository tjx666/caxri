import { createHash } from 'node:crypto';

import type { AgentChatDelegationNotice, DelegationNoticeEvent } from '@caxri/protocol';

import type { CaxriDatabase, DelegationNoticeKind, StoredDelegationNotice } from '../../db';
import { NOTICE_KINDS } from './kinds';
import type { NoticeItem } from './text';

/**
 * Turns claimed pending rows into formatted notice items by joining each task's receipt and optional hand-back grant.
 */
export function buildNoticeItems(
    database: Pick<CaxriDatabase, 'agentDelegations'>,
    rows: readonly StoredDelegationNotice[],
): NoticeItem[] {
    return rows.map((notice): NoticeItem => {
        const record = database.agentDelegations.get(notice.delegationId)!;
        const grant =
            notice.kind === 'handback' && notice.subjectId
                ? database.agentDelegations.handBacks.get(notice.subjectId)
                : undefined;
        return {
            delegationId: notice.delegationId,
            kind: notice.kind,
            ...(NOTICE_KINDS[notice.kind].carriesStatus && { status: record.receipt.status }),
            sessionId: record.receipt.sessionId,
            ...(grant && { handBackTrigger: grant.trigger }),
        };
    });
}

/**
 * Structured telemetry fields for one delivered or failed notice batch.
 */
export function noticeBatchSummary(
    rows: readonly StoredDelegationNotice[],
    deferrals: ReadonlyMap<string, { count: number }>,
    now: number,
): {
    kind: DelegationNoticeKind | 'mixed';
    batchSize: number;
    waitMs: number;
    deferrals: number;
} {
    const kinds = new Set(rows.map((notice) => notice.kind));
    return {
        kind: kinds.size === 1 ? rows[0].kind : 'mixed',
        batchSize: rows.length,
        waitMs: Math.max(...rows.map((notice) => now - notice.createdAt)),
        deferrals: rows.reduce((sum, notice) => sum + (deferrals.get(notice.id)?.count ?? 0), 0),
    };
}

/**
 * The closed event a Client turns into a status word for one item of a notice.
 */
export function noticeEvent(item: NoticeItem): DelegationNoticeEvent {
    return NOTICE_KINDS[item.kind].event(item);
}

/**
 * What a Chat stamps on a delivered notice message: each task, the Session it runs in, and the event. IDs and closed
 * values only, so the Client joins titles from its own Session data and never reads the message text.
 */
export function noticeDelivery(items: readonly NoticeItem[]): AgentChatDelegationNotice {
    const seen = new Set<string>();
    return {
        items: items
            .map((item) => ({
                delegationId: item.delegationId,
                sessionId: item.sessionId,
                event: noticeEvent(item),
            }))
            // Two questions of one task read as one row: the stamp does not tell them apart, and neither does a row.
            .filter(({ delegationId, event }) => {
                const key = `${delegationId}\0${event}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            }),
    };
}

/**
 * The digest a Chat matches a message against: the exact text Caxri delivered, trimmed as the Chat trims it. The Chat
 * domain hashes a message the same way (`chatTextDigest` of the trimmed text) to look the notice up.
 */
export function noticeTextDigest(text: string): string {
    return createHash('sha256').update(text.trim()).digest('hex');
}
