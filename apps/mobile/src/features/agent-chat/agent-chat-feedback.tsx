/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { use } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import type { AgentChatItem, AgentChatModelSwitchState } from '@caxri/protocol';
import {
    agentChatCommandReportMarkdown,
    agentChatNoticeHeading,
    agentChatNoticeMessage,
} from '@caxri/protocol';
import { CircleAlert, Clock, Gauge, SquareTerminal, TriangleAlert } from 'lucide-react-native';

import { Card } from '../../components/card';
import { useTranslation } from '../../i18n';
import { MONOSPACE_FONT } from '../../theme/monospace';
import { mobileSpace, mobileType } from '../../theme/scale';
import type { MobileTheme } from '../../theme/tokens';
import { ConversationMarkdown } from '../conversation/conversation-markdown';
import { AgentChatContinueAction } from './agent-chat-continue';
import { AgentChatUsageActionScope, agentChatUsageLimitButtons } from './agent-chat-usage-actions';
import { AgentChatUsageButtons } from './agent-chat-usage-buttons';
import {
    agentChatAutoContinueLabel,
    agentChatUsageLimitHeadline,
    agentChatUsageLimitReset,
} from './agent-chat-usage-limit';
import { useAgentChatUsageAction } from './use-agent-chat-usage-action';
import { useMinuteClock } from './use-minute-clock';

type Notice = Extract<AgentChatItem, { type: 'notice' }>;

/**
 * Continue with {model} when another quota group still has room, Continue now (or Continue, once the reset passed) and
 * Cancel for the turn a usage limit failed, on the Chat the timeline belongs to (`AgentChatUsageActionScope`).
 */
const UsageLimitActions = ({
    provider,
    scope,
    theme,
    turnId,
    usageLimit,
}: {
    provider: string;
    scope: {
        blockedReason: string | undefined;
        modelSwitch?: AgentChatModelSwitchState;
        terminalId: string;
    };
    theme: MobileTheme;
    turnId: string | undefined;
    usageLimit: NonNullable<Notice['usageLimit']>;
}) => {
    const { pending, run } = useAgentChatUsageAction(scope.terminalId);
    return (
        <AgentChatUsageButtons
            blockedReason={scope.blockedReason}
            buttons={agentChatUsageLimitButtons(usageLimit, turnId)}
            modelSwitch={scope.modelSwitch}
            onPress={(button) => {
                void run(button.action, turnId, button.model, button.params?.model);
            }}
            pending={pending}
            provider={provider}
            testID="chat-usage-limit"
            theme={theme}
        />
    );
};

/**
 * A turn the provider failed because the plan's usage limit is used up, after Desktop's notice: which window ran out
 * and when it resets, the provider's own words muted beneath, whether the Chat continues on its own once the limit
 * resets, Continue with {model} on another quota group's model when Server Core offers one (issue #4339), and Continue
 * now and Cancel for that wait. A control device also continues the failed turn in another Agent from here, and every
 * device sees where it continued.
 */
const UsageLimitContent = ({
    item,
    provider,
    theme,
    usageLimit,
}: {
    item: Notice;
    provider: string;
    theme: MobileTheme;
    usageLimit: NonNullable<Notice['usageLimit']>;
}) => {
    const { locale, t } = useTranslation();
    const now = useMinuteClock();
    const scope = use(AgentChatUsageActionScope);
    // A scheduled continuation already names the wait and its clock time; a second "Resets in" would repeat it.
    const reset =
        usageLimit.autoContinue?.status === 'waiting'
            ? undefined
            : agentChatUsageLimitReset(usageLimit, now, t);
    const detail = agentChatNoticeMessage(item, t);
    // A later turn failed on the limit too and carries the wait (Desktop collapses it the same way).
    if (usageLimit.superseded)
        return (
            <>
                <Gauge color={theme.muted} size={18} />
                <View style={styles.content} testID={`chat-usage-limit-${item.id}`}>
                    <Text selectable style={[styles.title, { color: theme.muted }]}>
                        {agentChatUsageLimitHeadline(usageLimit, provider, t)}
                    </Text>
                </View>
            </>
        );
    return (
        <>
            <Gauge color={theme.danger} size={18} />
            <View style={styles.content} testID={`chat-usage-limit-${item.id}`}>
                <Text selectable style={[styles.title, { color: theme.danger }]}>
                    {agentChatUsageLimitHeadline(usageLimit, provider, t)}
                    {reset ? <Text style={{ color: theme.muted }}> · {reset}</Text> : null}
                </Text>
                {/* A turn the usage guard stopped has no provider words; the headline says it all, as on Desktop. */}
                {detail && usageLimit.trigger !== 'usageGuard' ? (
                    <Text selectable style={[styles.body, { color: theme.muted }]}>
                        {detail}
                    </Text>
                ) : null}
                {usageLimit.autoContinue ? (
                    <View style={styles.auto}>
                        <Clock color={theme.muted} size={14} />
                        <Text style={[styles.body, styles.autoText, { color: theme.muted }]}>
                            {agentChatAutoContinueLabel(
                                usageLimit.autoContinue,
                                now,
                                locale,
                                t,
                                scope?.guardWindow,
                            )}
                        </Text>
                    </View>
                ) : null}
                {scope ? (
                    <UsageLimitActions
                        provider={provider}
                        scope={scope}
                        theme={theme}
                        turnId={item.turnId}
                        usageLimit={usageLimit}
                    />
                ) : null}
                {/* As on Desktop, only the failed turn offers a way on, and not once it continued by itself. */}
                {item.turnId && usageLimit.autoContinue?.status !== 'continued' ? (
                    <AgentChatContinueAction
                        continuedIn={usageLimit.continuedIn}
                        origin={{ kind: 'usageLimit', turnId: item.turnId }}
                        theme={theme}
                    />
                ) : null}
            </View>
        </>
    );
};

/**
 * Explicit provider feedback keeps its source and complete details visible, including after history restoration. An
 * error is the one failure the user may need to act on (`danger` edge); a warning or command output is informative and
 * keeps the quiet card, told apart by its glyph and text color rather than by fill.
 */
export function AgentChatFeedback({
    item,
    provider,
    theme,
}: {
    item: Notice;
    /**
     * The Agent's name, for a usage-limit headline.
     */
    provider: string;
    theme: MobileTheme;
}) {
    const { t } = useTranslation();
    // Command output (`/rename` confirming a title) is informative, so it stays neutral like Desktop's.
    const tone =
        item.kind === 'error'
            ? { Icon: CircleAlert, color: theme.danger }
            : item.kind === 'warning'
              ? { Icon: TriangleAlert, color: theme.warning }
              : { Icon: SquareTerminal, color: theme.muted };
    const { Icon, color } = tone;
    const report = agentChatCommandReportMarkdown(item);
    return (
        <Card
            style={styles.card}
            testID={`chat-feedback-${item.id}`}
            theme={theme}
            tone={item.kind === 'error' && !item.usageLimit?.superseded ? 'danger' : 'default'}
        >
            {item.kind === 'error' && item.usageLimit ? (
                <UsageLimitContent
                    item={item}
                    provider={provider}
                    theme={theme}
                    usageLimit={item.usageLimit}
                />
            ) : (
                <>
                    <Icon color={color} size={18} />
                    <View style={styles.content}>
                        {item.heading && (
                            <Text selectable style={[styles.title, { color }]}>
                                {agentChatNoticeHeading(item.heading, t)}
                            </Text>
                        )}
                        {/* A report Caxri lays out itself (`/skill-doctor`) renders its terminal table as a real table;
                        other command output lines its columns up with spaces, which only align in a monospace face.
                        Both as on Desktop. */}
                        {report ? (
                            <View testID={`chat-command-report-${item.id}`}>
                                <ConversationMarkdown isCompact text={report} theme={theme} />
                            </View>
                        ) : item.kind === 'output' ? (
                            <ScrollView
                                nestedScrollEnabled
                                persistentScrollbar
                                showsVerticalScrollIndicator
                                style={styles.outputScroll}
                            >
                                <ScrollView
                                    horizontal
                                    nestedScrollEnabled
                                    showsHorizontalScrollIndicator
                                >
                                    <Text selectable style={[styles.output, { color }]}>
                                        {item.message}
                                    </Text>
                                </ScrollView>
                            </ScrollView>
                        ) : item.message ? (
                            <ConversationMarkdown isCompact text={item.message} theme={theme} />
                        ) : null}
                    </View>
                </>
            )}
        </Card>
    );
}

const styles = StyleSheet.create({
    card: { flexDirection: 'row', gap: mobileSpace.md },
    content: { flex: 1, gap: mobileSpace.xs, minWidth: 0 },
    title: { ...mobileType.meta, fontWeight: '600' },
    body: mobileType.meta,
    output: { ...mobileType.caption, fontFamily: MONOSPACE_FONT, lineHeight: 17 },
    outputScroll: { maxHeight: 280 },
    auto: { alignItems: 'center', flexDirection: 'row', gap: mobileSpace.sm },
    autoText: { flex: 1 },
});
/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
