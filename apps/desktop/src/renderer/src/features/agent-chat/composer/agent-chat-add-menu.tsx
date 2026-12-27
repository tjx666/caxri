import { useRef } from 'react';

import type { LucideIcon } from 'lucide-react';
import {
    BookOpenText,
    Goal,
    Lightbulb,
    MessageCircleQuestion,
    Paperclip,
    Plus,
} from 'lucide-react';

import { ShortcutBadge } from '../../../components/shortcut-badge';
import { Button, FOCUS_RING_CLASS_NAME } from '../../../components/ui/button';
import {
    Menu,
    MenuCheckboxItem,
    MenuContent,
    MenuGroup,
    MenuGroupLabel,
    MenuItem,
    MenuTrigger,
} from '../../../components/ui/menu';
import { Spinner } from '../../../components/ui/spinner';
import { Tooltip } from '../../../components/ui/tooltip';
import { useTranslation } from '../../../i18n';
import { AgentIdentityIcon } from '../../../icons/agents/agent-identity-icon';
import { useCommandShortcut } from '../../../lib/keybindings';
import { cn } from '../../../lib/utilities';
import type { SessionReferenceCandidate } from '../../session/session-reference';
import { sessionTitleForDisplay } from '../../session/session-title';
import { agentChatAttachLabel } from '../transcript/agent-chat-presentation';

const ROW_CLASS_NAME = 'h-auto min-h-8 gap-2.5 py-1.5 text-[13px]';

/**
 * A row's name over its description in the `meta` size, as the permission menu sets its rows, so a long description
 * wraps onto further lines instead of being truncated (English Plan mode copy overflowed the menu width).
 */
function RowText({ description, label }: { description: string; label: string }) {
    return (
        <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{label}</span>
            <span className="text-[11px] leading-4 break-words text-muted">{description}</span>
        </span>
    );
}

/**
 * The composer's leading `+`, after the Codex app's: one menu of what the next message can carry. Under Add, Files and
 * folders opens the native macOS open panel through Main (`onPickPaths`), which takes several files and folders at
 * once: images attach and everything else, folders included, is cited by path. Chromium's file input cannot pick a
 * folder together with files, so it remains only in an SSH Host window, as Files, whose Agent cannot read this Mac's
 * paths anyway but can still take a picked image (each picked `File` carries its bytes, so that pick takes a drop's
 * route); Goal, only while the provider reports a goal command, puts the composer in Goal mode; Plan mode toggles the
 * provider's plan mode; Side chat, for a provider with one, opens the Chat's side chat (the `Cmd+;` command); Caxri
 * skill attaches a card that asks the Agent to load the `caxri-cli` skill with the message, so a request to open a
 * Session or manage a Project needs no prompt about the CLI. Under Sessions, the most recently opened Sessions with an
 * Agent conversation can be cited the way the `@` list cites them. Every row is a capability this Chat already has; the
 * menu only gathers them.
 */
export function AgentChatAddMenu({
    caxriSkill,
    canAttachImages,
    isBusy,
    onGoal,
    onPick,
    onPickPaths,
    onReferenceSession,
    onSideChat,
    planMode,
    sessions,
}: {
    /**
     * Whether the message carries the Caxri skill card, which the row toggles.
     */
    caxriSkill: { isAttached: boolean; onChange: (isAttached: boolean) => void };
    /**
     * Whether the provider accepts images (`capabilities.chatImages`), which decides what Files says a pick does.
     */
    canAttachImages: boolean;
    /**
     * Picked images are still being read, a long paste saved, or a Session reference written, so `+` shows progress.
     */
    isBusy: boolean;
    /**
     * Puts the composer in Goal mode; `undefined` when the provider reports no goal command.
     */
    onGoal: (() => void) | undefined;
    onPick: (files: File[]) => void;
    /**
     * Opens the panel for files and folders together, or `undefined` in an SSH Host window, which keeps the file-only
     * picker.
     */
    onPickPaths: (() => void) | undefined;
    onReferenceSession: (candidate: SessionReferenceCandidate) => void;
    /**
     * Opens the Chat's side chat; `undefined` when the provider has none.
     */
    onSideChat: (() => void) | undefined;
    /**
     * The provider's plan mode, or `undefined` for a provider without one.
     */
    planMode: { isOn: boolean; onChange: (isOn: boolean) => void } | undefined;
    sessions: readonly SessionReferenceCandidate[];
}) {
    const { t } = useTranslation();
    const inputReference = useRef<HTMLInputElement>(null);
    const planModeShortcut = useCommandShortcut('agentChat.togglePlanMode');
    const sideChatShortcut = useCommandShortcut('agentChat.openSideChat');
    return (
        <>
            <input
                aria-hidden
                className="hidden"
                multiple
                ref={inputReference}
                tabIndex={-1}
                type="file"
                onChange={(event) => {
                    onPick([...(event.target.files ?? [])]);
                    // Picking the same file again must fire `change` again.
                    event.target.value = '';
                }}
            />
            <Menu>
                <Tooltip content={t('agentChat.add.tooltip')}>
                    <MenuTrigger
                        aria-label={t('agentChat.add.tooltip')}
                        className={cn(
                            'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-muted transition-colors hover:bg-elevated hover:text-foreground data-popup-open:bg-elevated data-popup-open:text-foreground',
                            FOCUS_RING_CLASS_NAME,
                        )}
                    >
                        {isBusy ? <Spinner className="size-3.5" /> : <Plus className="size-4" />}
                    </MenuTrigger>
                </Tooltip>
                <MenuContent align="start" className="w-80 p-1.5" side="top" sideOffset={6}>
                    <MenuGroup>
                        <MenuGroupLabel>{t('agentChat.add.add')}</MenuGroupLabel>
                        <MenuItem
                            className={ROW_CLASS_NAME}
                            onClick={onPickPaths ?? (() => inputReference.current?.click())}
                        >
                            <Paperclip className="size-4 shrink-0 text-muted" />
                            <RowText
                                description={agentChatAttachLabel(
                                    canAttachImages,
                                    Boolean(onPickPaths),
                                    t,
                                )}
                                label={t(
                                    onPickPaths
                                        ? 'agentChat.add.filesAndFolders'
                                        : 'agentChat.add.files',
                                )}
                            />
                        </MenuItem>
                        {onGoal && (
                            <MenuItem className={ROW_CLASS_NAME} onClick={onGoal}>
                                <Goal className="size-4 shrink-0 text-muted" />
                                <RowText
                                    description={t('agentChat.add.goalDescription')}
                                    label={t('agentChat.add.goal')}
                                />
                            </MenuItem>
                        )}
                        <MenuCheckboxItem
                            checked={caxriSkill.isAttached}
                            className={ROW_CLASS_NAME}
                            closeOnClick
                            onCheckedChange={caxriSkill.onChange}
                        >
                            <BookOpenText className="size-4 shrink-0 text-muted" />
                            <RowText
                                description={t('agentChat.add.caxriSkillDescription')}
                                label={t('agentChat.skill.caxri')}
                            />
                        </MenuCheckboxItem>
                        {planMode && (
                            <MenuCheckboxItem
                                checked={planMode.isOn}
                                className={ROW_CLASS_NAME}
                                closeOnClick
                                onCheckedChange={planMode.onChange}
                            >
                                <Lightbulb className="size-4 shrink-0 text-muted" />
                                <RowText
                                    description={t('agentChat.permission.planModeDescription')}
                                    label={t('agentChat.permission.planMode')}
                                />
                                {planModeShortcut && (
                                    <ShortcutBadge compact shortcut={planModeShortcut} />
                                )}
                            </MenuCheckboxItem>
                        )}
                        {onSideChat && (
                            <MenuItem className={ROW_CLASS_NAME} onClick={onSideChat}>
                                <MessageCircleQuestion className="size-4 shrink-0 text-muted" />
                                <RowText
                                    description={t('agentChat.add.sideChatDescription')}
                                    label={t('agentChat.sideChat.title')}
                                />
                                {sideChatShortcut && (
                                    <ShortcutBadge compact shortcut={sideChatShortcut} />
                                )}
                            </MenuItem>
                        )}
                    </MenuGroup>
                    {sessions.length > 0 && (
                        <MenuGroup>
                            <MenuGroupLabel className="pt-2">
                                {t('agentChat.slash.sessions')}
                            </MenuGroupLabel>
                            {sessions.map((candidate) => (
                                <MenuItem
                                    key={candidate.sessionId}
                                    className={ROW_CLASS_NAME}
                                    onClick={() => onReferenceSession(candidate)}
                                >
                                    <span className="flex size-4 shrink-0 items-center justify-center">
                                        <AgentIdentityIcon
                                            identity={candidate.agentKind ?? 'shell'}
                                        />
                                    </span>
                                    <span className="min-w-0 shrink truncate">
                                        {sessionTitleForDisplay(candidate.title, t)}
                                    </span>
                                    {candidate.projectTitle && (
                                        <span className="max-w-[40%] shrink-0 truncate text-[11px] text-muted">
                                            {candidate.projectTitle}
                                        </span>
                                    )}
                                </MenuItem>
                            ))}
                        </MenuGroup>
                    )}
                </MenuContent>
            </Menu>
        </>
    );
}

/**
 * A composer mode while it is on: Plan mode beside `+`, Goal mode after the permission picker, as the Codex app places
 * them. The mode's glyph and word in the foreground color, as Synara and Superset show the mode in the composer's
 * footer, and a press turns it off. It is a pressed toggle named after the mode ("Plan mode"), so a screen reader hears
 * the mode and its state rather than a command, and its tooltip says what a press does, with the mode's shortcut when
 * it has one. It draws the same pressed fill and `--border` outline as the model picker's mode toggles, never
 * `--accent` (DESIGN.md Principle 2), so it reads as a mode that is on rather than as a plain word in the footer.
 */
export function AgentChatModeChip({
    icon: Icon,
    label,
    name,
    shortcut,
    turnOffLabel,
    onTurnOff,
}: {
    icon: LucideIcon;
    label: string;
    /**
     * The accessible name: the mode itself, such as "Plan mode".
     */
    name: string;
    shortcut?: string;
    turnOffLabel: string;
    onTurnOff: () => void;
}) {
    return (
        <Tooltip content={turnOffLabel} shortcut={shortcut}>
            <Button
                aria-label={name}
                aria-pressed
                className="h-7 gap-1 rounded-full border-border bg-[var(--selection)] px-2 text-[12px] text-foreground"
                size="sm"
                variant="ghost"
                onClick={onTurnOff}
            >
                <Icon className="size-3.5" />
                {label}
            </Button>
        </Tooltip>
    );
}
