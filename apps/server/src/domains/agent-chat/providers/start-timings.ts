/**
 * Collects rounded integer millisecond phase timings for the most recent provider `start()`, merged into
 * `agent_chat.process_started`.
 */
export class StartTimings {
    private recorded: Record<string, number> = {};

    get values(): Readonly<Record<string, number>> {
        return this.recorded;
    }

    reset(): void {
        this.recorded = {};
    }

    record(name: string, durationMs: number): void {
        this.recorded[name] = Math.max(0, Math.round(durationMs));
    }

    async measure<T>(name: string, task: () => Promise<T>): Promise<T> {
        const startedAt = performance.now();
        try {
            return await task();
        } finally {
            this.record(name, performance.now() - startedAt);
        }
    }

    measureImmediate<T>(name: string, task: () => T): T {
        const startedAt = performance.now();
        try {
            return task();
        } finally {
            this.record(name, performance.now() - startedAt);
        }
    }
}
