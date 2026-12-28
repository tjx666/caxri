/**
 * Privacy-safe skill slug extraction from tool arguments. Always returns only a bounded identifier matching
 * `/^[\w.:/@-]{1,80}$/`, never a filesystem path, command line, or prompt text.
 */
const SKILL_SLUG_PATTERN = /^[\w.:/@-]{1,80}$/u;
const SKILL_MD_PATH_PATTERN = /(?:^|[/\\])([\w.-]{1,80})[/\\]SKILL\.md$/iu;
const SKILL_MD_COMMAND_PATTERN = /(?:^|[\s"'=/\\])([\w.-]{1,80})[/\\]SKILL\.md\b/giu;
const CAXRI_SKILLS_GET_PATTERN = /\bskills\s+get\s+["']?([\w.:/@-]{1,80})["']?/giu;

export function normalizeSkillSlug(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim().replace(/^[$@]/u, '');
    if (!trimmed || trimmed.length > 80) return undefined;
    if (!SKILL_SLUG_PATTERN.test(trimmed)) return undefined;
    if (trimmed === '.' || trimmed === '..') return undefined;
    return trimmed;
}

export function skillSlugFromFilePath(filePath: unknown): string | undefined {
    if (typeof filePath !== 'string' || filePath.length === 0) return undefined;
    const normalized = filePath.trim();
    const match = SKILL_MD_PATH_PATTERN.exec(normalized);
    if (!match?.[1]) return undefined;
    return normalizeSkillSlug(match[1]);
}

export function skillSlugsFromCommand(command: unknown): string[] {
    if (typeof command !== 'string' || command.length === 0) return [];
    const slugs = new Set<string>();
    for (const match of command.matchAll(CAXRI_SKILLS_GET_PATTERN)) {
        const slug = normalizeSkillSlug(match[1]);
        if (slug) slugs.add(slug);
    }
    for (const match of command.matchAll(SKILL_MD_COMMAND_PATTERN)) {
        const slug = normalizeSkillSlug(match[1]);
        if (slug) slugs.add(slug);
    }
    return [...slugs];
}
