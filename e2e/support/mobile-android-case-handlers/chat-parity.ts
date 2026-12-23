import {
    executeMobileChatBareLinkScenario,
    executeMobileChatCodeLinkScenario,
} from '../mobile-agent-chat-bare-link-scenario';
import { executeMobileChatComposerImagesScenario } from '../mobile-agent-chat-composer-images-scenario';
import { executeMobileChatComposerImeScenario } from '../mobile-agent-chat-composer-ime-scenario';
import { executeMobileChatComposerMarkdownScenario } from '../mobile-agent-chat-composer-markdown-scenario';
import {
    executeMobileChatFileChipScenario,
    executeMobileChatFileLinkScenario,
    executeMobileChatMentionFileScenario,
    executeMobileChatMentionSessionProjectScenario,
    executeMobileChatMentionSessionScenario,
    executeMobileChatSlashScenario,
} from '../mobile-agent-chat-parity-scenario';
import { executeMobileChatQuestionMarkdownScenario } from '../mobile-agent-chat-question-markdown-scenario';
import { executeMobileChatUserLinkScenario } from '../mobile-agent-chat-user-link-scenario';
import { executeMobileChatUserMarkdownScenario } from '../mobile-agent-chat-user-markdown-scenario';
import type { MobileAndroidCaseHandler } from '../mobile-android-case-registry';

export const handlers = {
    'MOB-CHAT-FILE-CHIP-01': executeMobileChatFileChipScenario,
    'MOB-CHAT-FILE-LINK-01': executeMobileChatFileLinkScenario,
    'MOB-CHAT-BARE-LINK-01': executeMobileChatBareLinkScenario,
    'MOB-CHAT-CODE-LINK-01': executeMobileChatCodeLinkScenario,
    'MOB-CHAT-USER-LINK-01': executeMobileChatUserLinkScenario,
    'MOB-CHAT-USER-MARKDOWN-01': executeMobileChatUserMarkdownScenario,
    'MOB-CHAT-QUESTION-MARKDOWN-01': executeMobileChatQuestionMarkdownScenario,
    'MOB-CHAT-COMPOSER-MARKDOWN-01': executeMobileChatComposerMarkdownScenario,
    'MOB-CHAT-COMPOSER-IMAGES-01': executeMobileChatComposerImagesScenario,
    'MOB-CHAT-COMPOSER-IME-01': executeMobileChatComposerImeScenario,
    'MOB-CHAT-SLASH-01': executeMobileChatSlashScenario,
    'MOB-CHAT-MENTION-FILE-01': executeMobileChatMentionFileScenario,
    'MOB-CHAT-MENTION-SESSION-01': executeMobileChatMentionSessionScenario,
    'MOB-CHAT-MENTION-SESSION-PROJECT-01': executeMobileChatMentionSessionProjectScenario,
} satisfies Record<string, MobileAndroidCaseHandler>;
