import { describe, expect, it } from 'vitest';

import { interpolate } from '../../configuration/i18n-interpolate';
import { agentChatApprovalChoices, agentChatRequestTitle } from '../agent-chat-approval';
import { agentChatChangeKindLabel } from '../agent-chat-diff';
import type { AgentChatLabelTranslate } from '../agent-chat-labels';
import { formatShortDuration, translateAgentChatLabel } from '../agent-chat-labels';
import { agentChatLabelsEn } from '../agent-chat-labels-en';
import { agentChatLabelsZhCN } from '../agent-chat-labels-zh-cn';
import {
    agentChatPermissionModeDescription,
    agentChatPermissionModeLabel,
} from '../agent-chat-permissions';
import {
    agentChatActivity,
    agentChatFailureMessage,
    agentChatItemStatusLabel,
    agentChatNoticeHeading,
    agentChatWorkingVerb,
} from '../agent-chat-presentation';
import { agentChatTurnLabel, describeAgentChatWork } from '../agent-chat-work';
import { agentChatEditedFilesTitle } from '../artifacts/agent-chat-turn-artifacts';
import { botInboxKindLabel, botInboxReplyState } from '../bot/caxri-bot-inbox-presentation';
import { summarizeAgentChatWork } from '../tool-rows/agent-chat-work-summary';
import { agentToolLabel } from '../tool-rows/agent-tool-labels';

const zh: AgentChatLabelTranslate = (key, parameters) =>
    interpolate(agentChatLabelsZhCN[key], parameters);

const compareText = (left: string, right: string) => left.localeCompare(right);

const placeholders = (text: string) =>
    text
        .matchAll(/\{\{\s*(\w+)\s*\}\}/g)
        .map((match) => String(match[1]))
        .toArray()
        .toSorted(compareText);

describe('agent chat label catalogs', () => {
    it('translate every English key into a non-empty Chinese string with the same placeholders', () => {
        for (const [key, english] of Object.entries(agentChatLabelsEn)) {
            const chinese = (agentChatLabelsZhCN as Partial<Record<string, string>>)[key];
            expect(chinese, key).toBeTruthy();
            expect(placeholders(chinese ?? ''), key).toEqual(placeholders(english));
        }
        expect(Object.keys(agentChatLabelsZhCN).toSorted(compareText)).toEqual(
            Object.keys(agentChatLabelsEn).toSorted(compareText),
        );
    });

    it('defaults to English for callers without a translator', () => {
        expect(translateAgentChatLabel('agentChat.fold.workedFor', { duration: '2m' })).toBe(
            'Worked for 2m',
        );
        expect(agentChatTurnLabel({ durationMs: 121_000, status: 'completed' })).toBe(
            'Worked for 2m 1s',
        );
        expect(formatShortDuration(400)).toBe('<1s');
        expect(botInboxKindLabel('decision')).toBe('Decision');
    });
});

describe('agent chat labels in Simplified Chinese', () => {
    const fileChange = {
        id: 'f',
        type: 'fileChange' as const,
        status: 'completed' as const,
        changes: [
            { path: '/repo/src/a.ts', kind: 'update' as const, diff: '' },
            { path: '/repo/src/b.ts', kind: 'update' as const, diff: '' },
        ],
    };

    it('translates work rows, summaries, and turn folds', () => {
        expect(agentToolLabel('Edited', zh)).toBe('已编辑');
        expect(agentToolLabel('github', zh)).toBe('github');
        expect(describeAgentChatWork(fileChange, zh)).toMatchObject({
            label: '已编辑',
            subject: 'a.ts 等 1 个其他文件',
        });
        expect(describeAgentChatWork({ ...fileChange, status: 'failed' }, zh).label).toBe(
            interpolate(agentChatLabelsZhCN['agentChat.tool.failedTo'], {
                verb: agentChatLabelsZhCN['agentChat.tool.verb.edit'],
            }),
        );
        expect(summarizeAgentChatWork([fileChange], zh)).toBe('编辑了 2 个文件');
        expect(agentChatTurnLabel({ durationMs: 121_000, status: 'completed' }, zh)).toBe(
            '用时 2分 1秒',
        );
        expect(agentChatItemStatusLabel('failed', zh)).toBe('失败');
    });

    it('translates the status line, request cards, and failure banners', () => {
        expect(agentChatActivity(undefined, 'Codex', { hasConversation: true }, zh)?.text).toBe(
            '正在加载对话…',
        );
        expect(agentChatWorkingVerb('turn-1', zh)).not.toMatch(/[A-Z]/i);
        const request = {
            id: 'r',
            kind: 'command' as const,
            command: 'ls',
            itemId: 'i',
        };
        expect(agentChatRequestTitle(request, 'Codex', zh)).toBe('运行此命令？');
        expect(agentChatApprovalChoices(request, zh).map((choice) => choice.label)).toEqual([
            '运行',
            '在此对话中始终允许',
            '拒绝',
        ]);
        expect(
            agentChatFailureMessage(
                'process_exited',
                { providerName: 'codex', surface: 'mobile', canRetry: false },
                zh,
            ),
        ).toBe('Codex 意外停止。需要回复权限才能重试。');
        expect(
            agentChatFailureMessage(
                'models_unavailable',
                { providerName: 'Antigravity', surface: 'desktop' },
                zh,
            ),
        ).toBe('Antigravity 未能加载模型列表。请检查网络连接和登录状态后重试。');
        expect(
            agentChatFailureMessage(
                'models_unavailable',
                { providerName: 'Antigravity', surface: 'mobile' },
                zh,
            ),
        ).toBe('Antigravity 未能加载模型列表。请检查电脑上的网络连接和登录状态。');
    });

    it('translates file changes, permission levels, and Bot Inbox labels', () => {
        expect(agentChatChangeKindLabel('add', zh)).toBe('已添加');
        expect(agentChatEditedFilesTitle([{ kind: 'add', path: '/repo/a.ts' }], zh)).toBe(
            '创建了 a.ts',
        );
        expect(agentChatPermissionModeLabel('acceptEdits', 'codex', zh)).toBe('默认');
        expect(agentChatPermissionModeDescription('claude', 'readOnly', zh)).toBeUndefined();
        expect(botInboxKindLabel('hands', zh)).toBe('待你操作');
        expect(
            botInboxReplyState({ acknowledgedSequence: 2, replies: [{ sequence: 2 }] }, zh),
        ).toEqual({ isRead: true, label: 'Caxri Bot 已读' });
    });

    it('words provider feedback headings in the reader language and keeps provider names', () => {
        const hookFailed = {
            kind: 'hook',
            outcome: 'failed',
            hook: 'PreToolUse:Read',
            session: true,
            exitCode: 2,
        } as const;
        expect(agentChatNoticeHeading(hookFailed)).toBe(
            'Session Hook "PreToolUse:Read" failed (exit code 2)',
        );
        expect(agentChatNoticeHeading(hookFailed, zh)).toBe(
            '会话 Hook "PreToolUse:Read" 执行失败（退出码\u{A0}2）',
        );
        expect(
            agentChatNoticeHeading({ kind: 'provider', provider: 'claude', topic: 'warning' }, zh),
        ).toBe('Claude Code 警告');
        expect(agentChatNoticeHeading({ kind: 'event', event: 'inputBlocked' }, zh)).toBe(
            '输入被 Hook 拦截',
        );
        expect(agentChatNoticeHeading({ kind: 'command' }, zh)).toBe('命令输出');
        // Plugin and command names are the provider's own and stay untranslated.
        expect(
            agentChatNoticeHeading(
                { kind: 'command', plugin: 'review-tools', command: 'check' },
                zh,
            ),
        ).toBe('review-tools · /check');
    });
});
