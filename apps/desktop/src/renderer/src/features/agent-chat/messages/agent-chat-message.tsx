import { useDeferredValue, useMemo, useRef, useState } from 'react';

import type { MarkdownBlockOptions } from '@caxri/markdown';
import { createStreamingMarkdownParser, createStreamingMarkdownRepair } from '@caxri/markdown';
import type { AgentChatItem, AgentChatTurnArtifacts, AgentChatTurnMetrics } from '@caxri/protocol';
import {
    agentChatNoticeMessage,
    agentChatRetryHeadline,
    parseAgentChatGoalReply,
} from '@caxri/protocol';
import type { LucideIcon } from 'lucide-react';
import { Check, CircleAlert, Hourglass, RotateCw, ServerCrash, WifiOff } from 'lucide-react';

import { useSurfaceVisibility } from '@/hooks/surface-visibility/use-surface-visibility';

import { writeToClipboardWithFeedback } from '../../../components/copy-feedback';
import { CopyIconButton } from '../../../components/markdown/copy-icon-button';
import { MarkdownBlocks } from '../../../components/markdown/markdown-blocks';
import { useTranslation } from '../../../i18n';
import { textClipboard } from '../../../lib/clipboard';
import { cn } from '../../../lib/utilities';
import { AgentChatGoalNotice } from '../activity/agent-chat-goal-notice';
import { useAgentChatDiagrams } from '../hooks/use-agent-chat-diagrams';
import { useAgentChatDesktopFileActions } from '../hooks/use-agent-chat-open-file';
import {
    resolveAgentChatMessageText,
    useAgentChatPacedText,
} from '../hooks/use-agent-chat-paced-text';
import { useAgentChatReplyMenu } from '../hooks/use-agent-chat-reply-menu';
import { useAgentChatSkills } from '../hooks/use-agent-chat-skills';
import { useAgentChatTerminal } from '../hooks/use-agent-chat-terminal';
import { useAgentChatReferences } from '../references/use-agent-chat-references';
import { useAgentChatCommands } from '../run-command/use-agent-chat-commands';
import { openAgentChatLink } from '../transcript/agent-chat-links';
import { AgentChatCompactedNotice } from '../transcript/compaction/agent-chat-compacted-notice';
import { AgentChatTurnArtifactList } from '../turns/artifacts/agent-chat-turn-artifact-list';
import { AgentChatUsageLimitNotice } from '../usage-limit/agent-chat-usage-limit-notice';
import { AgentChatFeedback } from './agent-chat-feedback';
import { AgentChatMessageTime, AgentChatTurnMetricsLabel } from './agent-chat-message-time';
import { AgentChatReplyFrame } from './agent-chat-reply-frame';

const CHAT_PARSE_OPTIONS: MarkdownBlockOptions = { tables: true, fileLinks: true };

/**
 * Agent text rendered as Markdown. A streaming reply is parsed incrementally: each delta re-parses only the constructs
 * that can still change and keeps every settled block as the same object, so the memoized renderer skips it on a
 * reference check (see `createStreamingMarkdownParser`). The text is paced onto the screen a frame at a time so bursty
 * deltas read as steady typing, the deferred text lets React drop intermediate frames under load instead of queueing a
 * render for each, and unfinished syntax at the tail is completed so `**bold` does not flash as raw asterisks; the
 * repair also remembers the reply, so it rescans only the lines a delta touched.
 */
export function AgentChatMessage({
    canBreakoutTables,
    className,
    isStreaming,
    text,
    onOpenFile,
}: {
    canBreakoutTables?: boolean;
    className?: string;
    isStreaming: boolean;
    text: string;
    onOpenFile?: (target: string) => void;
}) {
    const { visibilityGeneration } = useSurfaceVisibility();
    const pacedText = useAgentChatPacedText(text, isStreaming);
    const deferredText = useDeferredValue(pacedText);
    const [catchUp, setCatchUp] = useState<{ floorText: string | undefined; generation: number }>({
        floorText: undefined,
        generation: visibilityGeneration,
    });
    if (catchUp.generation !== visibilityGeneration) {
        setCatchUp({
            floorText: isStreaming ? text : undefined,
            generation: visibilityGeneration,
        });
    } else if (!isStreaming && catchUp.floorText !== undefined) {
        setCatchUp({ floorText: undefined, generation: visibilityGeneration });
    }
    const visibleText = resolveAgentChatMessageText({
        catchUpFloorText:
            catchUp.generation === visibilityGeneration
                ? catchUp.floorText
                : isStreaming
                  ? text
                  : undefined,
        deferredText,
        isStreaming,
        pacedText,
    });
    const terminalId = useAgentChatTerminal();
    const [repair] = useState(createStreamingMarkdownRepair);
    const [parser] = useState(() => createStreamingMarkdownParser(CHAT_PARSE_OPTIONS));
    const source = useMemo(
        () => (isStreaming ? repair.repair(visibleText) : visibleText),
        [visibleText, isStreaming, repair],
    );
    const blocks = useMemo(() => parser.parse(source), [parser, source]);
    const commands = useAgentChatCommands(terminalId);
    const diagrams = useAgentChatDiagrams();
    const skills = useAgentChatSkills();
    const references = useAgentChatReferences();
    const desktopFiles = useAgentChatDesktopFileActions();
    return (
        <div className={cn('flex flex-col gap-3 text-[13px] leading-5 wrap-anywhere', className)}>
            <MarkdownBlocks
                blocks={blocks}
                canBreakoutTables={canBreakoutTables}
                commands={commands}
                diagrams={diagrams}
                isStreaming={isStreaming}
                variant="transcript"
                onOpenFile={onOpenFile}
                onOpenUrl={openAgentChatLink}
                onRevealFile={onOpenFile && desktopFiles?.reveal}
                onOpenFileInBrowser={onOpenFile && desktopFiles?.openInBrowser}
                referenceTerminalId={terminalId}
                references={references}
                skills={skills}
            />
        </div>
    );
}

/**
 * An Agent reply, with a Copy action, the time it was sent, and the turn's speed and cost underneath when it is the
 * reply that ends a turn. Commentary between tool calls carries no action row, so a long turn does not reserve empty
 * space under every reply. Every reply, the latest included, mounts its row only while the pointer is over it or
 * keyboard focus is inside it (`AgentChatReplyFrame`), so neither a finished turn nor a scrolled transcript is lined
 * with copy icons and times. The row keeps its height either way, so revealing it never shifts the transcript. Copy
 * takes the Markdown source, which pastes back into an issue, a document, or another Agent intact. The reply text is
 * selectable in an otherwise `select-none` transcript, as are the user's messages, notice text, reasoning, and code and
 * diff bodies; a native Cmd+C copies silently, as macOS apps do, and releasing a selection floats Copy and Add to
 * message over it (`AgentChatSelectionToolbar`). A right-click offers the same native menu a user message leads with
 * (Copy for a selection inside the reply, Copy Message for its Markdown source, and Add to Message), on every reply
 * including commentary that carries no action row. A reply that ends a turn which changed files or filed an issue or
 * pull request carries those cards between its text and the action row, as the Codex app does.
 */
export function AgentChatReply({
    artifacts,
    canCopy,
    item,
    metrics,
    onOpenFile,
}: {
    artifacts?: AgentChatTurnArtifacts;
    canCopy: boolean;
    item: Extract<AgentChatItem, { type: 'agentMessage' }>;
    /**
     * The finished turn's speed and cost, shown after the time on the reply that ends it.
     */
    metrics?: AgentChatTurnMetrics;
    onOpenFile?: (target: string) => void;
}) {
    const { t } = useTranslation();
    const container = useRef<HTMLDivElement>(null);
    const onContextMenu = useAgentChatReplyMenu({ container, text: item.text });
    const actions = canCopy
        ? !item.streaming && (
              <>
                  <CopyIconButton
                      className="-ml-1"
                      copy={() => writeToClipboardWithFeedback(textClipboard, item.text)}
                      label={t('agentChat.message.copy')}
                  />
                  {item.createdAt !== undefined && (
                      <AgentChatMessageTime timestamp={item.createdAt} />
                  )}
                  <AgentChatTurnMetricsLabel metrics={metrics} />
              </>
          )
        : null;
    return (
        <AgentChatReplyFrame
            actions={actions}
            data-agent-chat-reply=""
            ref={container}
            onContextMenu={onContextMenu}
        >
            <AgentChatMessage
                canBreakoutTables
                className="text-foreground select-text"
                isStreaming={item.streaming}
                text={item.text}
                onOpenFile={onOpenFile}
            />
            {artifacts && <AgentChatTurnArtifactList artifacts={artifacts} />}
        </AgentChatReplyFrame>
    );
}

/**
 * A notice in the transcript. An error is styled as one but is not a live `alert`: the timeline remounts its history on
 * every Chat switch and fold toggle, which would re-announce errors that happened long ago. A failure the user must act
 * on now lives in the dock's failure banner, which does announce. Its text is selectable so an error can be copied into
 * a search or an issue.
 */
export function AgentChatNotice({ item }: { item: Extract<AgentChatItem, { type: 'notice' }> }) {
    const { t } = useTranslation();
    if (item.kind === 'error' && item.usageLimit)
        return <AgentChatUsageLimitNotice item={item} usageLimit={item.usageLimit} />;
    const goal = parseAgentChatGoalReply(item);
    if (goal) return <AgentChatGoalNotice notice={goal} />;
    if (item.heading || item.kind === 'warning') return <AgentChatFeedback item={item} />;
    if (item.kind === 'compacted') return <AgentChatCompactedNotice item={item} />;
    if (item.kind === 'retrying') return <AgentChatRetryNotice item={item} />;
    const isError = item.kind === 'error';
    return (
        <div
            className={cn(
                'flex items-start gap-2 text-[12px] leading-5',
                isError ? 'text-danger' : 'text-muted',
            )}
        >
            {isError && <CircleAlert className="mt-0.5 size-3.5 shrink-0" />}
            <span className="wrap-anywhere whitespace-pre-line select-text">
                {agentChatNoticeMessage(item, t)}
            </span>
        </div>
    );
}

type RetryNotice = Extract<AgentChatItem, { type: 'notice' }>;

const RETRY_ICONS: Record<NonNullable<RetryNotice['retry']>['cause'], LucideIcon> = {
    connection: WifiOff,
    rateLimit: Hourglass,
    overloaded: ServerCrash,
    server: ServerCrash,
    other: RotateCw,
};

/**
 * A provider retrying a failed request: a `--warning` headline led by its cause's icon (a dropped connection shows
 * Wi-Fi off), with the attempt against the provider's limit, and the provider's own detail muted beneath it. A muted
 * line read as routine progress while the Agent was in fact stalled on a failing request. Once the turn makes progress
 * the row settles into a muted check and "Recovered after N retries". Like the sibling notices it is not a live
 * `status`: the timeline remounts its history, which would re-announce a retry that already passed.
 */
function AgentChatRetryNotice({ item }: { item: RetryNotice }) {
    const { t } = useTranslation();
    const Icon = item.retry ? RETRY_ICONS[item.retry.cause] : RotateCw;
    const headline = item.retry
        ? agentChatRetryHeadline(item.retry, t)
        : agentChatNoticeMessage(item, t);
    const isResolved = item.retry?.resolved === true;
    const detail = !isResolved && item.retry ? item.message : undefined;
    return (
        <div className="flex items-start gap-2 text-[12px] leading-5">
            {isResolved ? (
                <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted" />
            ) : (
                <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
            )}
            <div className="min-w-0 select-text">
                <div className={isResolved ? 'text-muted' : 'text-warning'}>{headline}</div>
                {detail && (
                    <div className="wrap-anywhere whitespace-pre-line text-muted">{detail}</div>
                )}
            </div>
        </div>
    );
}
