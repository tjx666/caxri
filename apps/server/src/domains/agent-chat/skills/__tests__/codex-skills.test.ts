import { describe, expect, it, vi } from 'vitest';

import type { JsonRpcConnection } from '../../json-rpc-connection';
import type { readCodexSkills } from '../codex-skills';
import { CODEX_SKILLS_FORCE_RELOAD_INTERVAL_MS, CodexSkillsReader } from '../codex-skills';

const connection = {} as JsonRpcConnection;
type Read = typeof readCodexSkills;
const forced = (read: { mock: { calls: Array<Parameters<Read>> } }) =>
    read.mock.calls.map((call) => call[2]?.forceReload);
const skill = { name: 'a', enabled: true, isProject: false, path: '/a/SKILL.md' };

describe('CodexSkillsReader', () => {
    it('forces a reload on the first read and then only once per interval', async () => {
        let time = 0;
        const read = vi.fn<Read>(() => Promise.resolve([skill]));
        const reader = new CodexSkillsReader(() => time, read);

        await reader.readSkills(connection, '/repo');
        await reader.readSkills(connection, '/repo');
        time = CODEX_SKILLS_FORCE_RELOAD_INTERVAL_MS - 1;
        await reader.readSkills(connection, '/repo');
        time = CODEX_SKILLS_FORCE_RELOAD_INTERVAL_MS;
        await reader.readSkills(connection, '/repo');

        expect(forced(read)).toEqual([true, false, false, true]);
    });

    it('keeps forcing until a forced read answers', async () => {
        const read = vi
            .fn<Read>()
            .mockResolvedValueOnce(undefined)
            .mockResolvedValueOnce([skill])
            .mockResolvedValue([skill]);
        const reader = new CodexSkillsReader(() => 0, read);

        await reader.readSkills(connection, '/repo');
        await reader.readSkills(connection, '/repo');
        await reader.readSkills(connection, '/repo');

        expect(forced(read)).toEqual([true, true, false]);
    });

    it('shares one request between concurrent reads', async () => {
        const { promise, resolve: release } = Promise.withResolvers<Array<typeof skill>>();
        const read = vi.fn<Read>(() => promise);
        const reader = new CodexSkillsReader(() => 0, read);

        const first = reader.readSkills(connection, '/repo');
        const second = reader.readSkills(connection, '/repo');
        release([skill]);

        await expect(Promise.all([first, second])).resolves.toEqual([[skill], [skill]]);
        expect(read).toHaveBeenCalledTimes(1);
    });
});
