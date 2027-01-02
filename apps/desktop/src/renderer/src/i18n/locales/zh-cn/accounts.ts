import type { TranslatedNamespace } from '@caxri/protocol';

import type { accounts as source } from '../en/accounts';

export const accounts: TranslatedNamespace<typeof source> = {
    'accounts.title': '账号与用量',
    'accounts.tabs.label': '账号与用量视图切换',
    'accounts.tabs.accounts': '账号与配额',
    'accounts.tabs.usage': '用量统计',
    'accounts.refresh': '刷新已观测状态',
    'accounts.refreshTooltip': '刷新 Agent CLI 可用状态、Claude 5 小时窗口状态与已观测配额快照',
    'accounts.refreshUsageTooltip': '刷新用量报表',
    'accounts.refreshFailed': '无法刷新账号状态',
    'accounts.status.installed': '已安装',
    'accounts.status.signedOut': '未登录',
    'accounts.quota.noneObserved': '暂未观测到套餐配额。运行一次该 Agent 对话后会自动显示。',
    'accounts.quota.notReported': '已安装 · {{provider}} 不上报套餐配额。',
    'accounts.quota.resetCreditReadOnlyNote': '在运行中的 Codex 会话状态栏里使用重置额度。',
    'accounts.signIn.inTerminal': '在终端中登录',
    'accounts.signIn.copyCommand': '复制登录命令',
    'accounts.signIn.copied': '已复制“{{command}}”。在终端运行完成登录后，点击刷新即可。',
    'accounts.signIn.copyFailed': '无法复制登录命令',
    'accounts.notInstalled.title': '未安装',
    'accounts.notInstalled.caption': '安装对应 CLI，或在设置中指定它的可执行文件路径。',
    'accounts.notInstalled.configure': '去配置…',
    'accounts.empty.title': '未检测到已安装的 Agent CLI',
    'accounts.empty.description':
        '安装 Claude Code、Codex、Antigravity 或 Grok Build，或在设置中配置可执行文件路径。',
    'accounts.claudeWindows.title': 'Claude 5 小时窗口',
    'accounts.multiAccountNote':
        '当前展示各 CLI 已登录的单账号状态与配额，多账号切换将在后续版本独立支持。',
};
