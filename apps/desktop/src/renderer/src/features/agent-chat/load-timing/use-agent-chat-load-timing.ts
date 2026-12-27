import { useEffect, useRef } from 'react';

import type { AgentChatSnapshot, TerminalRecord } from '@caxri/protocol';

import { recordAgentChatLoad } from '../../renderer-performance/jank-monitor';
import type { ChatLoadTiming } from '../../renderer-performance/jank-reporter';
import { isAgentChatConversationLoading } from '../transcript/agent-chat-presentation';

export interface AgentChatLoadObservation {
    hasConversation: boolean;
    hasSnapshot: boolean;
    hydrated: boolean;
    isError: boolean;
    isLoading: boolean;
    isSessionVisible: boolean;
    provider: string | undefined;
}

export type PendingChatLoadTiming = Omit<ChatLoadTiming, 'renderedAt'>;

/**
 * Pure state tracker for one Agent Chat cold-load measurement so timing semantics can be verified without mounting a
 * `.tsx` component.
 */
export class AgentChatLoadTracker {
    private hydrated: boolean | undefined;
    private readAt: number | undefined;
    private reported = false;
    private skeletonMs = 0;
    private skeletonStartedAt: number | undefined;
    private startedAt: number | undefined;

    private reset(): void {
        this.hydrated = undefined;
        this.readAt = undefined;
        this.skeletonMs = 0;
        this.skeletonStartedAt = undefined;
        this.startedAt = undefined;
    }

    /**
     * Advances the tracker for the latest render state. Returns a finalized sample (without `renderedAt`) once the
     * initial snapshot has arrived and the loading skeleton is gone.
     */
    observe(observation: AgentChatLoadObservation, now: number): PendingChatLoadTiming | undefined {
        if (this.reported) return undefined;
        if (!observation.isSessionVisible) {
            // Reset while hidden so switching away mid-load does not charge unrelated time to this Chat.
            this.reset();
            return undefined;
        }
        if (!observation.hasConversation) return undefined;
        if (observation.isError) {
            this.reported = true;
            this.reset();
            return undefined;
        }
        const startedAt = this.startedAt ?? now;
        this.startedAt = startedAt;
        if (observation.hasSnapshot && this.readAt === undefined) {
            this.readAt = now;
            this.hydrated = observation.hydrated;
        }
        if (observation.isLoading) {
            const skeletonStartedAt = this.skeletonStartedAt ?? now;
            this.skeletonStartedAt = skeletonStartedAt;
            return undefined;
        }
        if (this.skeletonStartedAt !== undefined) {
            this.skeletonMs += Math.max(0, now - this.skeletonStartedAt);
            this.skeletonStartedAt = undefined;
        }
        if (!observation.hasSnapshot) return undefined;
        this.reported = true;
        return {
            startedAt: this.startedAt,
            readAt: this.readAt ?? now,
            skeletonMs: Math.round(this.skeletonMs),
            provider: observation.provider ?? 'unknown',
            hydrated: this.hydrated ?? observation.hydrated,
        };
    }
}

/**
 * Measures mount-to-content cold-load latency for a visible Chat bound to an existing Agent Session, including any time
 * spent displaying the transcript skeleton, and forwards slow loads or skeleton flashes to `renderer.jank`. Returns
 * whether the conversation loading skeleton should remain shown.
 */
export function useAgentChatLoadTiming(input: {
    snapshot: AgentChatSnapshot | undefined;
    terminal: Pick<TerminalRecord, 'agentSessionId' | 'provider'> | undefined;
    isPending: boolean;
    isError: boolean;
    isSessionVisible: boolean;
}): { isLoading: boolean } {
    const trackerReference = useRef<AgentChatLoadTracker | undefined>(undefined);
    const pendingPaintReference = useRef<(() => void) | undefined>(undefined);
    const { snapshot, terminal, isPending, isError, isSessionVisible } = input;
    const hasConversation = Boolean(terminal?.agentSessionId);
    const hasSnapshot = snapshot !== undefined;
    const isHydrated = (snapshot?.items.length ?? 0) > 0;
    const isLoading = isAgentChatConversationLoading(snapshot, { hasConversation, isPending });
    const provider = terminal?.provider;

    useEffect(
        () => () => {
            pendingPaintReference.current?.();
            pendingPaintReference.current = undefined;
        },
        [],
    );

    // react-doctor-disable-next-line react-doctor/effect-needs-cleanup -- Cancel only on unmount (mount-only effect above) so a snapshot patch during the two paint frames never drops the sample.
    useEffect(() => {
        const tracker = trackerReference.current ?? new AgentChatLoadTracker();
        trackerReference.current = tracker;
        const ready = tracker.observe(
            {
                hasConversation,
                hasSnapshot,
                hydrated: isHydrated,
                isError,
                isLoading,
                isSessionVisible,
                provider,
            },
            performance.now(),
        );
        if (!ready) return;
        let firstFrame = 0;
        let secondFrame = 0;
        let isCanceled = false;
        firstFrame = requestAnimationFrame(() => {
            secondFrame = requestAnimationFrame(() => {
                pendingPaintReference.current = undefined;
                if (isCanceled) return;
                recordAgentChatLoad({ ...ready, renderedAt: performance.now() });
            });
        });
        // Cancel only on unmount so a snapshot patch arriving during the two paint frames does not drop the sample.
        pendingPaintReference.current = () => {
            isCanceled = true;
            cancelAnimationFrame(firstFrame);
            cancelAnimationFrame(secondFrame);
        };
    }, [hasConversation, hasSnapshot, isHydrated, isError, isLoading, isSessionVisible, provider]);

    return { isLoading };
}
