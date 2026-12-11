import { resolve } from 'node:path';

import type parcelWatcher from '@parcel/watcher';

import { NATIVE_WATCHER_BACKEND } from './native-backend';
import type { NativeWatchOperations } from './native-operations';

export type NativeListener = (error: Error | null, events: parcelWatcher.Event[]) => void;

/**
 * What identifies one OS watcher: a root and an ignore list.
 */
export interface NativeChannelTarget {
    root: string;
    ignore?: readonly string[];
}

/**
 * One live `@parcel/watcher` subscription shared by every registration with the same normalized root and ignore list.
 * Each registrant keeps its own listener, so error, rescan, and fallback handling stay per registration; only the OS
 * watcher is shared. The last listener to leave releases the subscription.
 */
interface SharedNativeChannel {
    listeners: Set<NativeListener>;
    subscription: Promise<parcelWatcher.AsyncSubscription>;
}

/**
 * Identity of a shared native subscription: the normalized root plus the ignore list, since two registrations over one
 * directory with different ignores need different event streams.
 */
function nativeChannelKey(target: NativeChannelTarget): string {
    return JSON.stringify([
        resolve(target.root),
        (target.ignore ?? []).toSorted((a, b) => a.localeCompare(b)),
    ]);
}

/**
 * Deduplicates native subscriptions per {@link nativeChannelKey}. Many Agent Terminals share one transcript directory,
 * so without sharing each would spend one of the hub's capped native slots on the same OS watcher and push the
 * user-facing Files root onto polling.
 */
export class NativeChannelPool {
    private readonly channels = new Map<string, SharedNativeChannel>();

    constructor(
        private readonly subscribe: () => typeof parcelWatcher.subscribe,
        private readonly operations: NativeWatchOperations,
    ) {}

    private async dropWhenSubscribeFails(key: string, channel: SharedNativeChannel): Promise<void> {
        try {
            await channel.subscription;
        } catch {
            // Each joiner surfaces the failure itself; the channel only needs to stop counting against the cap.
            if (this.channels.get(key) === channel) this.channels.delete(key);
        }
    }

    /**
     * Distinct native subscriptions, including ones still subscribing: the process-wide resource the hub caps.
     */
    get size(): number {
        return this.channels.size;
    }

    /**
     * Whether joining `target` would reuse a live or in-flight subscription instead of opening a new one.
     */
    has(target: NativeChannelTarget): boolean {
        return this.channels.has(nativeChannelKey(target));
    }

    /**
     * Whether joining `target` would need a new subscription beyond `maximum`; joining a shared one is free.
     */
    isFull(target: NativeChannelTarget, maximum: number): boolean {
        return !this.has(target) && this.size >= maximum;
    }

    /**
     * Joins (or creates) the shared subscription for `target`. A failed subscribe rejects every joiner and clears the
     * channel so a later attempt subscribes afresh. The returned subscription only detaches this listener; the OS
     * watcher is released when the last listener leaves.
     */
    async join(
        target: NativeChannelTarget,
        listener: NativeListener,
    ): Promise<parcelWatcher.AsyncSubscription> {
        const key = nativeChannelKey(target);
        let channel = this.channels.get(key);
        if (!channel) {
            const listeners = new Set<NativeListener>();
            const created: SharedNativeChannel = {
                listeners,
                subscription: this.operations.track(
                    this.subscribe()(
                        target.root,
                        (error, events) => {
                            for (const each of listeners) each(error, events);
                        },
                        {
                            backend: NATIVE_WATCHER_BACKEND,
                            ...(target.ignore && { ignore: [...target.ignore] }),
                        },
                    ),
                ),
            };
            this.channels.set(key, created);
            // Registered before any joiner awaits, so the channel is cleared before a joiner's rejection handler runs.
            void this.dropWhenSubscribeFails(key, created);
            channel = created;
        }
        const joined = channel;
        joined.listeners.add(listener);
        let native: parcelWatcher.AsyncSubscription;
        try {
            native = await joined.subscription;
        } catch (error) {
            joined.listeners.delete(listener);
            throw error;
        }
        let isDetached = false;
        return {
            unsubscribe: async () => {
                if (isDetached) return;
                isDetached = true;
                joined.listeners.delete(listener);
                if (joined.listeners.size > 0) return;
                if (this.channels.get(key) === joined) this.channels.delete(key);
                await native.unsubscribe();
            },
        };
    }
}
