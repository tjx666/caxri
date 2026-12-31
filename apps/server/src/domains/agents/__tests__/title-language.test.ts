import { agentChatTextWithPathReferences, formatAgentChatSessionReference } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { agentTitleContextFromMessages, extractAgentTitleMessage } from '../title/context';
import {
    buildAgentTitlePrompt,
    normalizeGeneratedAgentTitle,
    shouldDeferOpeningNamingForLanguage,
} from '../title/generation';
import {
    MODEL_SWITCH_CONTINUE_PROMPT,
    NETWORK_ERROR_CONTINUE_PROMPT,
    USAGE_LIMIT_CONTINUE_PROMPT,
} from '../visible-transcript-message';

describe('Session title language detection', () => {
    it('ignores Caxri file, skill, and Session reference wrappers when choosing language', () => {
        const fileWithImage = agentChatTextWithPathReferences(
            '[Image #1]',
            [{ path: '/Users/me/Desktop/monthly-report.html', isDirectory: false }],
            'Antigravity',
        );
        const fileContext = {
            opening: [
                { role: 'user' as const, text: fileWithImage },
                { role: 'assistant' as const, text: '我来核对这份月度对账明细。' },
            ],
            recent: [],
        };
        expect(buildAgentTitlePrompt(fileContext)).toContain(
            '<title_language>Chinese</title_language>',
        );
        expect(
            normalizeGeneratedAgentTitle('Monthly report reconciliation', fileContext),
        ).toBeUndefined();
        expect(normalizeGeneratedAgentTitle('月度对账明细核对', fileContext)).toBe(
            '月度对账明细核对',
        );

        const skillWithImage = agentChatTextWithPathReferences('[Image #1]', [], 'Antigravity', [
            { name: 'caxri-cli' },
        ]);
        const skillContext = {
            opening: [
                { role: 'user' as const, text: skillWithImage },
                { role: 'assistant' as const, text: '我来检查会话列表。' },
            ],
            recent: [],
        };
        expect(buildAgentTitlePrompt(skillContext)).toContain(
            '<title_language>Chinese</title_language>',
        );

        const sessionReference = formatAgentChatSessionReference({
            filePath: '/tmp/caxri-session-references/session-1.md',
            title: '费用偏低排查',
        });
        const sessionReferenceContext = {
            opening: [{ role: 'user' as const, text: `${sessionReference} [Image #1]` }],
            recent: [],
        };
        expect(buildAgentTitlePrompt(sessionReferenceContext)).toContain(
            '<title_language>Chinese</title_language>',
        );
    });

    it('ignores bare email addresses, file paths, and leading slash commands', () => {
        for (const openingPrompt of [
            'octocat@example.com [Image #1]',
            '/Users/me/workspace/report.csv [Image #1]',
            '~/Desktop/logs.txt',
            '/daily-report',
            '$commit',
        ]) {
            const context = {
                opening: [
                    { role: 'user' as const, text: openingPrompt },
                    { role: 'assistant' as const, text: '我来生成今天的汇总报告。' },
                ],
                recent: [],
            };
            expect(buildAgentTitlePrompt(context)).toContain(
                '<title_language>Chinese</title_language>',
            );
        }
    });

    it('prefers an unambiguous CJK assistant reply over a Latin-only opening prompt', () => {
        const commandWithAsciiArguments = {
            opening: [
                { role: 'user' as const, text: '/session-retro agy sessions' },
                { role: 'assistant' as const, text: '我先提取本地会话记录并做复盘分析。' },
            ],
            recent: [],
        };
        expect(buildAgentTitlePrompt(commandWithAsciiArguments)).toContain(
            '<title_language>Chinese</title_language>',
        );

        const pastedTerminalLog = {
            opening: [
                { role: 'user' as const, text: 'Error: EACCES permission denied in update-all' },
                { role: 'assistant' as const, text: '这个报错是目录权限导致的。' },
            ],
            recent: [],
        };
        expect(buildAgentTitlePrompt(pastedTerminalLog)).toContain(
            '<title_language>Chinese</title_language>',
        );

        // Pure English conversations still stay Latin.
        const englishConversation = {
            opening: [
                { role: 'user' as const, text: '/review-pr auth retry' },
                { role: 'assistant' as const, text: 'Reviewing the authentication retry flow.' },
            ],
            recent: [],
        };
        expect(buildAgentTitlePrompt(englishConversation)).toContain(
            '<title_language>Latin</title_language>',
        );
    });

    it('excludes hidden auto-continue prompts and /compact from title context', () => {
        const context = agentTitleContextFromMessages([
            { role: 'user', text: USAGE_LIMIT_CONTINUE_PROMPT },
            { role: 'user', text: NETWORK_ERROR_CONTINUE_PROMPT },
            { role: 'user', text: MODEL_SWITCH_CONTINUE_PROMPT },
            { role: 'user', text: '/compact' },
            { role: 'user', text: '/audit-architecture-debt' },
            { role: 'assistant', text: '我先从架构债扫描开始。' },
        ]);
        expect(context.opening).toEqual([
            { role: 'user', text: '/audit-architecture-debt' },
            { role: 'assistant', text: '我先从架构债扫描开始。' },
        ]);
        expect(buildAgentTitlePrompt(context)).toContain(
            '<title_language>Chinese</title_language>',
        );

        expect(
            extractAgentTitleMessage({
                type: 'user',
                message: { content: USAGE_LIMIT_CONTINUE_PROMPT },
            }),
        ).toBeUndefined();
        expect(
            extractAgentTitleMessage({
                type: 'user',
                message: {
                    content:
                        '<command-message>compact</command-message>\n<command-name>/compact</command-name>',
                },
            }),
        ).toBeUndefined();
    });

    it('defers turnStarted naming until a reply confirms language when opening language is ambiguous', () => {
        const attachmentOnly = {
            opening: [
                {
                    role: 'user' as const,
                    text: agentChatTextWithPathReferences(
                        '[Image #1]',
                        [{ path: '/Users/me/Desktop/report.html', isDirectory: false }],
                        'Antigravity',
                    ),
                },
            ],
            recent: [],
        };
        expect(shouldDeferOpeningNamingForLanguage(attachmentOnly, 'en')).toBe(true);
        expect(shouldDeferOpeningNamingForLanguage(attachmentOnly, 'zh-CN')).toBe(true);

        const asciiSlashCommand = {
            opening: [{ role: 'user' as const, text: '/session-retro agy sessions' }],
            recent: [],
        };
        expect(shouldDeferOpeningNamingForLanguage(asciiSlashCommand, 'en')).toBe(true);
        expect(shouldDeferOpeningNamingForLanguage(asciiSlashCommand, 'zh-CN')).toBe(true);

        const chineseSlashCommand = {
            opening: [{ role: 'user' as const, text: '/goal 修复登录重试' }],
            recent: [],
        };
        expect(shouldDeferOpeningNamingForLanguage(chineseSlashCommand, 'zh-CN')).toBe(false);

        const latinPrompt = {
            opening: [{ role: 'user' as const, text: 'Fix login retry timeout' }],
            recent: [],
        };
        expect(shouldDeferOpeningNamingForLanguage(latinPrompt, 'en')).toBe(false);
        expect(shouldDeferOpeningNamingForLanguage(latinPrompt, undefined)).toBe(false);
        expect(shouldDeferOpeningNamingForLanguage(latinPrompt, 'zh-CN')).toBe(true);

        // Once the assistant reply is present, never defer.
        expect(
            shouldDeferOpeningNamingForLanguage(
                {
                    opening: [
                        { role: 'user', text: 'Fix login retry timeout' },
                        { role: 'assistant', text: 'Checking retry logic.' },
                    ],
                    recent: [],
                },
                'zh-CN',
            ),
        ).toBe(false);
    });
});
