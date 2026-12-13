import { describe, expect, it } from 'vitest';

import { agentChatCommandReportMarkdown } from '../agent-chat-skill-doctor';

/**
 * The layout Claude Code 2.1 prints for `/skill-doctor`, with invented skill names.
 */
const REPORT = [
    'Skills loaded this session',
    '',
    '  skill              source           context  7d tokens   uses  last used',
    '  alpha-skill        userSettings         ~90          -     0×  never',
    '  beta:beta_tool     beta-plugin         ~120       9.3m    71×  31 days',
    '  gamma              projectSettings        -     627.8k     6×  today',
    '',
    "  context = this skill's one-line listing in the system prompt, included every turn",
    '  (dash = not in the current listing, costs nothing)',
    '  7d tokens = tokens attributed to the skill over the last 7 days',
    '',
    '1 skill loaded but never used. Disable in /skills.',
    '',
    'Plugins not used recently',
    '',
    '  beta-plugin  last used 30 days ago',
    '',
    '  Manage these in /plugin',
].join('\n');

function notice(message: string, command = 'skill-doctor') {
    return {
        id: 'notice',
        type: 'notice' as const,
        kind: 'output' as const,
        heading: { kind: 'command' as const, command },
        message,
    };
}

describe('the /skill-doctor report', () => {
    it('lays its terminal table out as a Markdown table with its legend, remarks, and sections', () => {
        expect(agentChatCommandReportMarkdown(notice(REPORT))).toBe(
            [
                '**Skills loaded this session**',
                '',
                '| skill | source | context | 7d tokens | uses | last used |',
                '| --- | --- | ---: | ---: | ---: | --- |',
                String.raw`| alpha-skill | userSettings | \~90 | - | 0× | never |`,
                String.raw`| beta:beta\_tool | beta-plugin | \~120 | 9.3m | 71× | 31 days |`,
                '| gamma | projectSettings | - | 627.8k | 6× | today |',
                '',
                "- **context**: this skill's one-line listing in the system prompt, included every turn (dash = not in the current listing, costs nothing)",
                '- **7d tokens**: tokens attributed to the skill over the last 7 days',
                '',
                '1 skill loaded but never used. Disable in /skills.',
                '',
                '**Plugins not used recently**',
                '',
                '- **beta-plugin** · last used 30 days ago',
                '',
                'Manage these in /plugin',
            ].join('\n'),
        );
    });

    it('keeps the verbatim text when the output has no table, or for another command', () => {
        expect(
            agentChatCommandReportMarkdown(notice('No skills loaded this session.')),
        ).toBeUndefined();
        expect(agentChatCommandReportMarkdown(notice(REPORT, 'context'))).toBeUndefined();
        expect(
            agentChatCommandReportMarkdown({ ...notice(REPORT), kind: 'error' }),
        ).toBeUndefined();
    });
});
