import type { TranslatedNamespace } from '@caxri/protocol';

import type { browserAuthHud as source } from '../en/browser-auth-hud';

export const browserAuthHud: TranslatedNamespace<typeof source> = {
    'browserAuthHud.badge.login': '浏览器登录',
    'browserAuthHud.badge.approval': '浏览器审批',
    'browserAuthHud.badge.open': '已打开链接',
    'browserAuthHud.badge.keychain': '钥匙串授权',
    'browserAuthHud.keychainTarget': 'macOS 钥匙串',
    'browserAuthHud.codeLabel': '验证码',
    'browserAuthHud.agent.shell': '终端',
    'browserAuthHud.overflowMore': 'Caxri 中另有 {{count}} 项',
};
