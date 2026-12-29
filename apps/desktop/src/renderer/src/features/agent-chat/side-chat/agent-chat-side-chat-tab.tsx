import { useEffect, useRef, useState } from 'react';

import { agentProviderCatalog } from '@caxri/protocol';
import { ArrowUp, SquareArrowOutUpRight } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import { Tooltip } from '../../../components/ui/tooltip';
import { useTranslation } from '../../../i18n';
import { useTerminal } from '../../../stores/selectors';
import { AGENT_CHAT_PRIMARY_ACTION_CLASS_NAME } from '../agent-chat-stop-button';
import {
    AgentChatDesktopFilesContext,
    useAgentChatDesktopFiles,
    useAgentChatOpenFile,
} from '../hooks/use-agent-chat-open-file';
import {
    askAgentChatSideQuestion,
    convertAgentChatSideChatToSession,
    discardAgentChatSideChatIfChatGone,
    isAgentChatSideChatBusy,
    retryAgentChatSideQuestion,
    useAgentChatSideChatStore,
} from './agent-chat-side-chat-commands';
import { isAgentChatSideSendKey } from './agent-chat-side-chat-composer-keys';
import { AgentChatSideExchange } from './agent-chat-side-exchange';
import type { SideChatExchange } from './agent-chat-side-thread';
import { agentChatSideHistory } from './agent-chat-side-thread';

const STATE_CLASS_NAME =
    'flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-[13px] text-muted';

const NO_EXCHANGES: readonly SideChatExchange[] = [];

/**
 * Title and "Convert to Session", which moves the answered Q&A into a new Chat in a new Session.
 */
function SideChatHeader({
    exchanges,
    terminalId,
}: {
    exchanges: readonly SideChatExchange[];
    terminalId: string;
}) {
    const { t } = useTranslation();
    const canConvert = agentChatSideHistory(exchanges).length > 0;
    return (
        <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
            <h2 className="m-0 min-w-0 flex-1 truncate text-[13px] leading-5 font-semibold text-foreground">
                {t('agentChat.sideChat.title')}
            </h2>
            <Tooltip
                content={t(
                    canConvert
                        ? 'agentChat.sideChat.convertTooltip'
                        : 'agentChat.sideChat.askFirst',
                )}
            >
                {/* aria-disabled, not disabled: a natively disabled button never opens its tooltip. */}
                <Button
                    aria-disabled={!canConvert || undefined}
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                        if (!canConvert) return;
                        void convertAgentChatSideChatToSession(terminalId);
                    }}
                >
                    <SquareArrowOutUpRight aria-hidden="true" className="size-3" />
                    {t('agentChat.sideChat.convert')}
                </Button>
            </Tooltip>
        </header>
    );
}

/**
 * The side chat's own input. Enter asks, Shift+Enter breaks the line, and Ask is held while an earlier question is
 * still pending so each follow-up carries the answer before it.
 */
function SideChatComposer({ isBusy, terminalId }: { isBusy: boolean; terminalId: string }) {
    const { t } = useTranslation();
    const [draft, setDraft] = useState('');
    const input = useRef<HTMLTextAreaElement>(null);
    useEffect(() => input.current?.focus(), []);
    const canSend = draft.trim().length > 0 && !isBusy;
    const sendTooltipKey = isBusy
        ? 'agentChat.sideChat.waitForAnswer'
        : canSend
          ? 'agentChat.sideChat.send'
          : 'agentChat.sideChat.askFirst';
    const send = (): void => {
        if (!canSend) return;
        void askAgentChatSideQuestion(terminalId, draft);
        setDraft('');
    };
    return (
        <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-1 pb-3">
            {/* Same shell as the Chat composer: a surface card whose border stays unchanged on focus, no form-field ring. */}
            <div className="flex flex-col rounded-lg border border-border bg-surface">
                <textarea
                    aria-label={t('agentChat.sideChat.placeholder')}
                    className="block field-sizing-content max-h-48 min-h-[4.5rem] w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[13px] leading-5 text-inherit outline-none placeholder:text-muted"
                    placeholder={t('agentChat.sideChat.placeholder')}
                    ref={input}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                        if (
                            !isAgentChatSideSendKey({
                                ...event,
                                isComposing: event.nativeEvent.isComposing,
                            })
                        )
                            return;
                        event.preventDefault();
                        send();
                    }}
                />
                <div className="flex justify-end px-2 pb-2">
                    <Tooltip content={t(sendTooltipKey)}>
                        {/* aria-disabled, not disabled: a natively disabled button never opens its tooltip. */}
                        <Button
                            aria-disabled={!canSend || undefined}
                            aria-label={t('agentChat.sideChat.send')}
                            className={AGENT_CHAT_PRIMARY_ACTION_CLASS_NAME}
                            size="icon"
                            variant="ghost"
                            onClick={send}
                        >
                            <ArrowUp aria-hidden="true" className="size-4" strokeWidth={2.25} />
                        </Button>
                    </Tooltip>
                </div>
            </div>
        </div>
    );
}

/**
 * A Chat's side chat: quick questions answered from its context without joining its conversation, opened beside the
 * Chat as a tab. Everything lives in Renderer memory; closing the tab keeps the thread until its Chat is gone.
 */
export function AgentChatSideChatTab({ tab }: { tab: { terminalId: string } }) {
    const { terminalId } = tab;
    const { t } = useTranslation();
    const terminal = useTerminal(terminalId);
    const openFile = useAgentChatOpenFile(terminalId);
    const desktopFiles = useAgentChatDesktopFiles(terminalId);
    const exchanges = useAgentChatSideChatStore(
        (state) => state.threads[terminalId] ?? NO_EXCHANGES,
    );
    const list = useRef<HTMLDivElement>(null);
    useEffect(() => () => discardAgentChatSideChatIfChatGone(terminalId), [terminalId]);
    useEffect(() => {
        list.current?.scrollTo({ top: list.current.scrollHeight });
    }, [exchanges]);
    const provider = terminal && terminal.kind !== 'shell' ? terminal.kind : undefined;
    if (!provider)
        return <div className={STATE_CLASS_NAME}>{t('agentChat.sideChat.unavailable')}</div>;
    const catalog = agentProviderCatalog[provider];
    if (!catalog.capabilities.chatSideQuestion)
        return (
            <div className={STATE_CLASS_NAME}>
                {t('agentChat.sideChat.unsupported', { agent: catalog.displayName })}
            </div>
        );
    const isBusy = isAgentChatSideChatBusy(exchanges);
    return (
        <div className="flex h-full min-h-0 flex-col">
            <SideChatHeader exchanges={exchanges} terminalId={terminalId} />
            <div
                className="agent-chat-transcript-viewport min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
                ref={list}
            >
                {exchanges.length === 0 ? (
                    <p className="m-0 mx-auto max-w-md px-6 py-10 text-center text-[13px] leading-5 text-muted">
                        {t('agentChat.sideChat.hint')}
                    </p>
                ) : (
                    <AgentChatDesktopFilesContext value={desktopFiles}>
                        <ul className="agent-chat-transcript-column m-0 flex list-none flex-col gap-5 py-4">
                            {exchanges.map((exchange) => (
                                <AgentChatSideExchange
                                    canRetry={!isBusy}
                                    exchange={exchange}
                                    key={exchange.id}
                                    onOpenFile={openFile}
                                    onRetry={() => {
                                        void retryAgentChatSideQuestion(terminalId, exchange.id);
                                    }}
                                />
                            ))}
                        </ul>
                    </AgentChatDesktopFilesContext>
                )}
            </div>
            <SideChatComposer isBusy={isBusy} terminalId={terminalId} />
        </div>
    );
}
