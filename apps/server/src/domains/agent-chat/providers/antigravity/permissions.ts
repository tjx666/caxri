import type { AgentChatPermission, AgentChatPermissionMode } from '@caxri/protocol';

import { antigravityMode, antigravityPermission } from './items';

/**
 * Confirmed permission state of one live Antigravity Chat launch.
 *
 * Mirrors `ClaudePermissionState`: tracks the launch-time `--dangerously-skip-permissions` flag separately from the ACP
 * session mode (`default`, `acceptEdits`, `auto`, `plan`), and reports `applied: false` while opening, while a
 * `session/set_mode` call is in flight, or after a mode switch failed. Parent approval coverage reads
 * {@link appliedPermission} and never trusts an unconfirmed or in-flight mode.
 */
export class AntigravityPermissionState {
    private launchedMode: AgentChatPermissionMode | undefined;
    private launchedPlan = false;
    private level: AgentChatPermissionMode | undefined;
    private planMode = false;
    private isConfirmed = false;
    private inFlight = 0;
    private generation = 0;

    /**
     * Records the permission chosen for the process launch before `session/new` or `session/load`.
     */
    prepareLaunch(permissionMode: AgentChatPermissionMode, isPlanMode: boolean): void {
        this.generation += 1;
        this.launchedMode = permissionMode;
        this.launchedPlan = isPlanMode;
        this.level = permissionMode;
        this.planMode = isPlanMode;
        this.isConfirmed = false;
    }

    /**
     * Resets confirmation when the ACP session is opening or recycling.
     */
    markOpening(): void {
        this.generation += 1;
        this.isConfirmed = false;
    }

    get isLaunchedFullAccess(): boolean {
        return this.launchedMode === 'fullAccess';
    }

    get launchTarget(): AgentChatPermission {
        return {
            ...(this.launchedMode && { permissionMode: this.launchedMode }),
            planMode: this.launchedPlan,
        };
    }

    /**
     * Marks the initial mode confirmed when the opened session already matches the launch target.
     */
    confirmOpened(openedModeId: string | undefined): boolean {
        const isMatches = openedModeId === antigravityMode(this.launchTarget);
        if (isMatches) {
            this.generation += 1;
            this.isConfirmed = true;
        }
        return isMatches;
    }

    /**
     * Wraps a `session/set_mode` call so `appliedPermission()` reports `applied: false` while the switch is in flight
     * and stays unconfirmed if the switch rejects. Uses a monotonic generation so an older overlapping switch or
     * pre-recycle call can never overwrite a newer mode transition.
     */
    async switchMode(
        permission: AgentChatPermission,
        applyMode: (target: AgentChatPermission) => Promise<void>,
    ): Promise<void> {
        const generation = ++this.generation;
        this.inFlight += 1;
        this.isConfirmed = false;
        try {
            await applyMode(permission);
        } finally {
            this.inFlight -= 1;
        }
        if (this.generation !== generation) return;
        this.level = permission.permissionMode ?? this.level;
        this.planMode = permission.planMode;
        this.isConfirmed = true;
    }

    /**
     * Applies a mode change pushed by `agy acp` and returns the new Chat permission when it differs from `current`.
     */
    observeMode(modeId: string, current: AgentChatPermission): AgentChatPermission | undefined {
        const next = antigravityPermission(modeId, current, this.isLaunchedFullAccess);
        if (!next) return undefined;
        this.generation += 1;
        this.level = next.permissionMode;
        this.planMode = next.planMode;
        this.isConfirmed = true;
        if (next.permissionMode === current.permissionMode && next.planMode === current.planMode)
            return undefined;
        return next;
    }

    /**
     * What this launch runs under now, and whether it is confirmed by `agy acp`.
     */
    appliedPermission(): {
        permissionMode?: AgentChatPermissionMode;
        planMode: boolean;
        applied: boolean;
    } {
        return {
            ...(this.level && { permissionMode: this.level }),
            planMode: this.planMode,
            applied: this.isConfirmed && this.inFlight === 0,
        };
    }
}
