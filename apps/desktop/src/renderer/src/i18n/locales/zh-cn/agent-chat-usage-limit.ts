import type { TranslatedNamespace } from '@caxri/protocol';

import type { agentChatUsageLimit as source } from '../en/agent-chat-usage-limit';

export const agentChatUsageLimit: TranslatedNamespace<typeof source> = {
    'agentChat.usageLimit.session': '{{provider}} 的 5 小时额度已用完',
    'agentChat.usageLimit.sessionGroup': '{{group}} 模型的 5 小时额度已用完',
    'agentChat.usageLimit.weekly': '{{provider}} 的每周额度已用完',
    'agentChat.usageLimit.unknown': '{{provider}} 的额度已用完',
    'agentChat.usageLimit.guardStopped': '{{provider}} 的每周额度即将用完，Caxri 已停止这一回合',
    'agentChat.usageLimit.guardStoppedSession':
        '{{provider}} 的 5 小时额度即将用完，Caxri 已停止这一回合',
    'agentChat.usageLimit.continueWithModel': '用 {{model}} 继续',
    'agentChat.usageLimit.continueWithModelTooltip':
        '把此对话切换到另一配额组的 {{model}}，并继续这一回合',
    'agentChat.usageLimit.continueWithModelFailed': '无法切换模型',
    'agentChat.usageLimit.continueIn': '在 {{provider}} 中继续',
    'agentChat.usageLimit.continueElsewhere': '在其他 Agent 中继续',
    'agentChat.usageLimit.chooseAgent': '选择其他 Agent',
    'agentChat.usageLimit.continueTooltip':
        '在此项目中新建会话，由 {{provider}} 接着这段对话继续工作',
    'agentChat.usageLimit.noTarget': '没有其他 Agent 可以接手',
    'agentChat.continueMenu.label': '在其他 Agent 中继续',
    'agentChat.continueMenu.needsChatReason': '以对话方式打开 Agent 后才能在其他 Agent 中继续',
    'agentChat.continueMenu.noConversationReason': '此 Agent 还没有对话',
    'agentChat.usageLimit.continueFailed': '无法在其他 Agent 中继续',
    'agentChat.usageLimit.auto.waiting': '将在 {{time}} 自动继续（{{duration}}后）',
    'agentChat.usageLimit.auto.continuing': '正在自动继续…',
    'agentChat.usageLimit.auto.continued': '已于 {{time}} 自动继续',
    'agentChat.usageLimit.auto.missed': '额度已重置',
    'agentChat.usageLimit.auto.skipped.resetUnknown': '不会自动继续：未获得重置时间',
    'agentChat.usageLimit.auto.skipped.resetTooFar': '不会自动继续：额度要 24 小时以后才重置',
    'agentChat.usageLimit.auto.skipped.attemptsUsed':
        '已连续自动继续 {{count}} 次仍遇到限额，不再自动继续',
    'agentChat.usageLimit.auto.skipped.usageGuard': '每周额度即将用完，不会自动继续',
    'agentChat.usageLimit.auto.skipped.sessionGuard': '5 小时额度即将用完，不会自动继续',
    'agentChat.usageLimit.auto.continueNow': '立即继续',
    'agentChat.usageLimit.auto.continue': '继续',
    'agentChat.usageLimit.auto.cancel': '不再等待',
    'agentChat.usageLimit.auto.cancelTooltip': '不再等待，对话保持现状',
    'agentChat.usageLimit.auto.continueFailed': '无法继续此对话',
    'agentChat.usageLimit.auto.cancelFailed': '无法取消自动继续',
    'agentChat.usageLimit.unavailable.current': '当前对话',
    'agentChat.usageLimit.unavailable.notInstalled': '未安装',
    'agentChat.usageLimit.unavailable.unsupported': '不支持对话',
    'agentChat.usageLimit.unavailable.usageLimited': '每周额度即将用完',
    'agentChat.usageLimit.unavailable.usageLimitedUntil': '每周额度即将用完，{{reset}}',
    'agentChat.message.sendBlockedUsageGuard': '每周额度即将用完，请在用量提示中交接',
    'agentChat.queue.pausedUsageGuard': '队列已暂停 · 每周额度即将用完',
    'agentChat.message.sendBlockedSessionGuard': '5 小时额度即将用完，请在用量提示中继续',
    'agentChat.queue.pausedSessionGuard': '队列已暂停 · 5 小时额度即将用完',
    'agentChat.creditsNotice.credits': '{{provider}} 每周额度已用 {{percent}}%：新请求改用积分继续',
    'agentChat.creditsNotice.creditsLeft':
        '{{provider}} 每周额度已用 {{percent}}%：新请求改用积分继续，剩余 {{balance}}',
    'agentChat.creditsNotice.extraUsage':
        '{{provider}} 每周额度已用 {{percent}}%：新请求改用额外用量继续',
    'agentChat.creditsNotice.extraUsageLeft':
        '{{provider}} 每周额度已用 {{percent}}%：新请求改用额外用量继续，本月剩余 {{balance}}',
    'agentChat.creditsNotice.detail': '每周额度重置前，新请求会消耗账号积分（{{reset}}）。',
    'agentChat.creditsNotice.dismiss': '一天内不再提示',
    'agentChat.usageGuard.headline': '{{provider}} 已用掉每周额度的 {{percent}}%',
    'agentChat.usageGuard.detail':
        'Caxri 已暂停新请求，{{reset}}，以便你在额度用完前交接这项工作。',
    'agentChat.usageGuard.generate': '生成交接文档',
    'agentChat.usageGuard.generateTooltip':
        '由 {{provider}} 用最后一点每周额度写一份交接文档。每个账号在每周额度重置前只能生成一次',
    'agentChat.usageGuard.generating': '正在写交接文档…',
    'agentChat.usageGuard.used': '此账号本周已生成过交接文档',
    'agentChat.usageGuard.generateFailed': '无法生成交接文档',
    'agentChat.usageGuard.openElsewhere': '在其他 Agent 中继续',
    'agentChat.usageGuard.allowChat': '仅当前会话继续',
    'agentChat.usageGuard.allowChatTooltip':
        '仅允许当前会话在重置前使用预留额度；其他已暂停的会话、队列和委派仍保持暂停',
    'agentChat.usageGuard.continueAll': '全部继续',
    'agentChat.usageGuard.continueAllTooltip': '在每周额度重置前恢复此 {{provider}} 账号的全部请求',
    'agentChat.usageGuard.continueAllSessionTooltip':
        '在 5 小时额度重置前恢复 {{group}} 的全部请求',
    'agentChat.usageGuard.continueAllGroupWeeklyTooltip':
        '在每周额度重置前恢复 {{group}} 的全部请求',
    'agentChat.usageGuard.continueAnywayFailed': '无法恢复请求',
    'agentChat.usageGuard.document': '交接文档',
    'agentChat.usageGuard.copy': '复制交接文档',
    'agentChat.usageGuard.failed.rejected': '交接请求被拒绝。在其他 Agent 中继续仍会带上这段对话',
    'agentChat.usageGuard.failed.timeout': '交接超时。在其他 Agent 中继续仍会带上这段对话',
    'agentChat.usageGuard.failed.unavailable': '交接未能开始。在其他 Agent 中继续仍会带上这段对话',
    'agentChat.usageGuard.failed.empty': '交接文档为空。在其他 Agent 中继续仍会带上这段对话',
    'agentChat.usageGuard.continuedIn': '已在此继续',
    'agentChat.usageGuard.sessionHeadline': '{{group}} 模型的 5 小时额度已用 {{percent}}%',
    'agentChat.usageGuard.groupWeeklyHeadline': '{{group}} 模型的每周额度已用 {{percent}}%',
    'agentChat.usageGuard.providerSessionHeadline': '{{provider}} 的 5 小时额度已用 {{percent}}%',
    'agentChat.usageGuard.sessionDetail':
        'Caxri 已暂停新请求（{{reset}}），剩余额度留给切换模型前压缩这段对话。',
    'agentChat.usageGuard.sessionDetailUsedUp': 'Caxri 已暂停这些模型的新请求（{{reset}}）。',
    'agentChat.usageGuard.groupWeeklyDetail':
        'Caxri 已暂停这些模型的新请求（{{reset}}）。可切换模型或仅放行当前会话继续。',
    'agentChat.usageGuard.providerSessionDetail': 'Caxri 已暂停新请求（{{reset}}）。',
    'agentChat.usageGuard.customDetail':
        'Caxri 已在你设定的 {{threshold}}% 上限处暂停新请求（预留 {{reserve}}%，{{reset}}）。',
    'agentChat.usageGuard.customDetailUsedUp': 'Caxri 已暂停新请求（{{reset}}）。',
    'agentChat.usageGuard.compactAndSwitch': '压缩后用 {{model}} 继续',
    'agentChat.usageGuard.compactAndSwitchTooltip':
        '趁缓存仍有效，先用当前模型压缩这段对话，再改用 {{model}} 继续',
    'agentChat.usageGuard.compacting': '正在压缩…',
    'agentChat.usageGuard.waitingToSwitch': '压缩完成后将切换到 {{model}}…',
    'agentChat.usageGuard.switchingTo': '正在切换到 {{model}}…',
    'agentChat.usageGuard.compactAndSwitchFailed': '无法压缩并切换模型',
};
