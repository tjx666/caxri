import type { ReportedAgentSkill } from '../../agents';
import type { JsonRpcConnection } from '../json-rpc-connection';

/**
 * A skills read only decorates the composer menu; one that hangs leaves the menu on the filesystem scan.
 */
const SKILLS_LIST_TIMEOUT_MS = 10_000;

type Json = Record<string, unknown>;

const record = (value: unknown): Json | undefined =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Json)
        : undefined;

/**
 * The skills a Codex `skills/list` answer describes (`SkillsListResponse`: one entry per requested cwd, each with
 * `SkillMetadata` rows). Rows without a name or a `SKILL.md` path are dropped. Codex marks a skill it has turned off
 * with `enabled: false`; the scope `repo` is a Project skill, while `user`, `system`, `admin`, and plugin skills are
 * not.
 */
function codexReportedSkills(result: unknown): ReportedAgentSkill[] | undefined {
    const data = record(result)?.data;
    if (!Array.isArray(data)) return undefined;
    return data.flatMap((entry) => {
        const rows = record(entry)?.skills;
        return Array.isArray(rows) ? rows.flatMap((row) => reportedSkill(record(row))) : [];
    });
}

function reportedSkill(skill: Json | undefined): ReportedAgentSkill[] {
    if (!skill) return [];
    const { name, description, path, scope, enabled } = skill;
    if (typeof name !== 'string' || typeof path !== 'string' || !path.endsWith('SKILL.md'))
        return [];
    return [
        {
            name,
            ...(typeof description === 'string' && { description }),
            enabled: enabled !== false,
            isProject: scope === 'repo',
            path,
        },
    ];
}

/**
 * Asks the running app-server, if any, for the Chat's working directory. With `forceReload` Codex rescans plugins and
 * skill roots from disk, which is what makes a plugin enabled or disabled since the last read show up; without it Codex
 * answers from its own cache.
 */
export async function readCodexSkills(
    connection: JsonRpcConnection | undefined,
    cwd: string,
    options: { forceReload?: boolean } = {},
): Promise<ReportedAgentSkill[] | undefined> {
    if (!connection?.isOpen) return undefined;
    const result = await connection.request(
        'skills/list',
        { cwds: [cwd], forceReload: options.forceReload ?? true },
        SKILLS_LIST_TIMEOUT_MS,
    );
    return codexReportedSkills(result);
}

/**
 * How long a `forceReload` read stands in for later ones. A forced reload rescans every plugin and skill root and
 * measured up to 20 seconds on a machine with many plugins, so a Chat forces it at most this often; a plugin enabled
 * mid-session appears on the first open after the window.
 */
export const CODEX_SKILLS_FORCE_RELOAD_INTERVAL_MS = 30_000;

/**
 * One Chat's Codex skills reads. The first read, and the first one past {@link CODEX_SKILLS_FORCE_RELOAD_INTERVAL_MS}
 * since the last forced one, asks with `forceReload` (the documented plugin-enabled-mid-session case); the reads in
 * between let Codex answer from its cache. Concurrent reads share one request. A failed or empty forced read does not
 * start the interval, so the next open forces again.
 */
export class CodexSkillsReader {
    private lastForcedAt: number | undefined;
    private inFlight: Promise<ReportedAgentSkill[] | undefined> | undefined;

    constructor(
        private readonly now: () => number = Date.now,
        private readonly read: typeof readCodexSkills = readCodexSkills,
    ) {}

    private async load(
        connection: JsonRpcConnection | undefined,
        cwd: string,
        isForceReload: boolean,
        startedAt: number,
    ): Promise<ReportedAgentSkill[] | undefined> {
        try {
            const skills = await this.read(connection, cwd, { forceReload: isForceReload });
            if (isForceReload && skills) this.lastForcedAt = startedAt;
            return skills;
        } finally {
            this.inFlight = undefined;
        }
    }

    readSkills(
        connection: JsonRpcConnection | undefined,
        cwd: string,
    ): Promise<ReportedAgentSkill[] | undefined> {
        if (this.inFlight) return this.inFlight;
        const startedAt = this.now();
        const isForceReload =
            this.lastForcedAt === undefined ||
            startedAt - this.lastForcedAt >= CODEX_SKILLS_FORCE_RELOAD_INTERVAL_MS;
        const request = this.load(connection, cwd, isForceReload, startedAt);
        this.inFlight = request;
        return request;
    }
}
