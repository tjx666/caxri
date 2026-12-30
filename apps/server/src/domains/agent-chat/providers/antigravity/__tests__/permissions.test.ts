import { describe, expect, it } from 'vitest';

import { AntigravityPermissionState } from '../permissions';

describe('AntigravityPermissionState', () => {
    it('stays unapplied while opening and confirms when opened mode matches launch target', () => {
        const state = new AntigravityPermissionState();
        state.prepareLaunch('acceptEdits', false);

        expect(state.appliedPermission()).toEqual({
            permissionMode: 'acceptEdits',
            planMode: false,
            applied: false,
        });
        expect(state.confirmOpened('default')).toBe(false);
        expect(state.appliedPermission().applied).toBe(false);

        expect(state.confirmOpened('accept-edits')).toBe(true);
        expect(state.appliedPermission()).toEqual({
            permissionMode: 'acceptEdits',
            planMode: false,
            applied: true,
        });
    });

    it('marks unapplied while a switch is in flight and stays unapplied if the switch fails', async () => {
        const state = new AntigravityPermissionState();
        state.prepareLaunch('acceptEdits', false);
        state.confirmOpened('accept-edits');

        const gate = Promise.withResolvers<void>();
        const pending = state.switchMode({ permissionMode: 'ask', planMode: false }, async () => {
            await gate.promise;
        });

        expect(state.appliedPermission().applied).toBe(false);
        gate.resolve();
        await pending;
        expect(state.appliedPermission()).toEqual({
            permissionMode: 'ask',
            planMode: false,
            applied: true,
        });

        await expect(
            state.switchMode({ permissionMode: 'acceptEdits', planMode: false }, () =>
                Promise.reject(new Error('rpc failed')),
            ),
        ).rejects.toThrow('rpc failed');
        expect(state.appliedPermission().applied).toBe(false);
    });

    it('preserves fullAccess across mode notifications while tracking planMode and auto accurately', () => {
        const state = new AntigravityPermissionState();
        state.prepareLaunch('fullAccess', false);
        expect(state.confirmOpened('default')).toBe(true);
        expect(state.appliedPermission()).toEqual({
            permissionMode: 'fullAccess',
            planMode: false,
            applied: true,
        });

        const intoPlan = state.observeMode('plan', {
            permissionMode: 'fullAccess',
            planMode: false,
        });
        expect(intoPlan).toEqual({ permissionMode: 'fullAccess', planMode: true });
        expect(state.appliedPermission()).toEqual({
            permissionMode: 'fullAccess',
            planMode: true,
            applied: true,
        });

        // Non-fullAccess launch switching to auto keeps auto confirmed (coverage still rejects auto).
        const autoState = new AntigravityPermissionState();
        autoState.prepareLaunch('acceptEdits', false);
        autoState.confirmOpened('accept-edits');
        expect(
            autoState.observeMode('auto', { permissionMode: 'acceptEdits', planMode: false }),
        ).toEqual({ permissionMode: 'auto', planMode: false });
        expect(autoState.appliedPermission()).toEqual({
            permissionMode: 'auto',
            planMode: false,
            applied: true,
        });
    });

    it('prevents a stale switchMode from overwriting a newer transition or recycle', async () => {
        const state = new AntigravityPermissionState();
        state.prepareLaunch('acceptEdits', false);
        state.confirmOpened('accept-edits');

        const slow = Promise.withResolvers<void>();
        const fast = Promise.withResolvers<void>();
        const first = state.switchMode(
            { permissionMode: 'ask', planMode: false },
            () => slow.promise,
        );
        const second = state.switchMode(
            { permissionMode: 'acceptEdits', planMode: true },
            () => fast.promise,
        );

        fast.resolve();
        await second;
        expect(state.appliedPermission()).toEqual({
            permissionMode: 'acceptEdits',
            planMode: true,
            applied: false,
        });

        slow.resolve();
        await first;
        expect(state.appliedPermission()).toEqual({
            permissionMode: 'acceptEdits',
            planMode: true,
            applied: true,
        });

        // A recycle mid-flight must stay unapplied even after the stale switch resolves.
        const recycled = Promise.withResolvers<void>();
        const stale = state.switchMode(
            { permissionMode: 'ask', planMode: false },
            () => recycled.promise,
        );
        state.markOpening();
        recycled.resolve();
        await stale;
        expect(state.appliedPermission().applied).toBe(false);
    });
});
