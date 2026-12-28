import { describe, expect, it } from 'vitest';

import {
    normalizeSkillSlug,
    skillSlugFromFilePath,
    skillSlugsFromCommand,
} from '../skill-detector';

describe('skill-detector', () => {
    it('extracts normalized skill slugs from SKILL.md paths without keeping the path', () => {
        expect(skillSlugFromFilePath('/repo/.agents/skills/unit-testing/SKILL.md')).toBe(
            'unit-testing',
        );
        expect(skillSlugFromFilePath(String.raw`C:\work\skills\token-audit\SKILL.md`)).toBe(
            'token-audit',
        );
        expect(skillSlugFromFilePath('/repo/src/index.ts')).toBeUndefined();
        expect(skillSlugFromFilePath('/repo/../SKILL.md')).toBeUndefined();
    });

    it('extracts skill slugs from caxri skills get commands and SKILL.md command reads', () => {
        expect(
            skillSlugsFromCommand('caxri skills get "caxri-cli" --full && cat debug/SKILL.md'),
        ).toEqual(['caxri-cli', 'debug']);
        expect(skillSlugsFromCommand('ls -la /tmp')).toEqual([]);
    });

    it('rejects malformed or overly long identifiers', () => {
        expect(normalizeSkillSlug('$review')).toBe('review');
        expect(normalizeSkillSlug('..')).toBeUndefined();
        expect(normalizeSkillSlug('has spaces inside')).toBeUndefined();
        expect(normalizeSkillSlug('a'.repeat(81))).toBeUndefined();
    });
});
