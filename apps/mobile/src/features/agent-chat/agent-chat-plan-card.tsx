/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import type { AgentChatPlan } from '@caxri/protocol';
import { agentChatPlanProgress } from '@caxri/protocol';
import {
    Check,
    ChevronDown,
    Circle,
    CircleDot,
    CircleSlash,
    CircleX,
    ListTodo,
} from 'lucide-react-native';

import { Card } from '../../components/card';
import { Spinner } from '../../components/spinner';
import { useTranslation } from '../../i18n';
import { mobileControl, mobileSpace, mobileType } from '../../theme/scale';
import type { MobileTheme } from '../../theme/tokens';
import { useDockLayoutTransition } from './use-dock-layout-transition';

/**
 * Past this many steps the progress segments would shrink to slivers, so the row keeps only the count, as on Desktop.
 */
const MAX_PROGRESS_SEGMENTS = 10;

const StepGlyph = ({
    isTurnRunning,
    status,
    theme,
}: {
    isTurnRunning: boolean;
    status: AgentChatPlan['steps'][number]['status'];
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    switch (status) {
        case 'completed': {
            return (
                <Check
                    accessibilityLabel={t('chat.plan.completed')}
                    color={theme.success}
                    size={14}
                />
            );
        }
        case 'inProgress': {
            return isTurnRunning ? (
                <Spinner
                    accessibilityLabel={t('chat.plan.inProgress')}
                    color={theme.muted}
                    size={14}
                />
            ) : (
                <CircleDot
                    accessibilityLabel={t('chat.plan.inProgress')}
                    color={theme.muted}
                    size={14}
                />
            );
        }
        case 'failed': {
            return (
                <CircleX
                    accessibilityLabel={t('chat.plan.failed')}
                    color={theme.danger}
                    size={14}
                />
            );
        }
        case 'skipped': {
            return (
                <CircleSlash
                    accessibilityLabel={t('chat.plan.skipped')}
                    color={theme.muted}
                    size={14}
                />
            );
        }
        case 'pending': {
            return (
                <Circle accessibilityLabel={t('chat.plan.pending')} color={theme.muted} size={14} />
            );
        }
    }
};

/**
 * The latest plan the Agent reported, docked above the composer like Desktop's: one row (the step the Agent is on, a
 * segment per step, and the count) that expands to the full list. A step left in progress after the turn ended is shown
 * still, so nothing spins while nothing runs.
 */
export const AgentChatPlanCard = ({
    isTurnRunning,
    plan,
    theme,
}: {
    isTurnRunning: boolean;
    plan: AgentChatPlan;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const [isExpanded, setExpanded] = useState(false);
    const { completed, current, failed, skipped, total } = agentChatPlanProgress(plan);
    const isDone = total > 0 && failed === 0 && completed + skipped === total;
    const layout = useDockLayoutTransition();
    return (
        <Animated.View layout={layout} style={styles.dock} testID="agent-chat-plan">
            <Card padded={false} theme={theme}>
                <Pressable
                    accessibilityLabel={
                        current
                            ? t('chat.plan.progressCurrent', { completed, current, total })
                            : t('chat.plan.progress', { completed, total })
                    }
                    accessibilityRole="button"
                    accessibilityState={{ expanded: isExpanded }}
                    onPress={() => setExpanded((expanded) => !expanded)}
                    style={styles.header}
                    testID="agent-chat-plan-toggle"
                >
                    <ListTodo color={theme.muted} size={14} />
                    <Text style={[styles.label, { color: theme.text }]}>
                        {t('chat.plan.title')}
                    </Text>
                    <Text numberOfLines={1} style={[styles.current, { color: theme.muted }]}>
                        {!isExpanded && current ? current : ''}
                    </Text>
                    {total <= MAX_PROGRESS_SEGMENTS ? (
                        <View style={styles.segments}>
                            {plan.steps.map((step, index) => (
                                // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- One segment per step position; steps carry no identity and may repeat their text.
                                <View
                                    key={index}
                                    style={[
                                        styles.segment,
                                        {
                                            backgroundColor:
                                                step.status === 'completed'
                                                    ? theme.success
                                                    : step.status === 'failed'
                                                      ? theme.danger
                                                      : step.status === 'inProgress'
                                                        ? theme.muted
                                                        : theme.border,
                                        },
                                    ]}
                                />
                            ))}
                        </View>
                    ) : null}
                    <Text
                        style={[
                            styles.count,
                            {
                                color:
                                    failed > 0
                                        ? theme.danger
                                        : isDone
                                          ? theme.success
                                          : theme.muted,
                            },
                        ]}
                    >
                        {completed}/{total}
                    </Text>
                    <ChevronDown
                        color={theme.muted}
                        size={14}
                        style={isExpanded ? styles.chevronOpen : null}
                    />
                </Pressable>
                {isExpanded ? (
                    <ScrollView nestedScrollEnabled style={styles.steps}>
                        {plan.explanation ? (
                            <Text style={[styles.explanation, { color: theme.muted }]}>
                                {plan.explanation}
                            </Text>
                        ) : null}
                        {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list -- A plan lists a handful of steps under a short explanation in one bounded scroll. */}
                        {plan.steps.map((step, index) => (
                            // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- Steps carry no identity and may repeat their text; the position is the step.
                            <View key={index} style={styles.step}>
                                <View style={styles.glyph}>
                                    <StepGlyph
                                        isTurnRunning={isTurnRunning}
                                        status={step.status}
                                        theme={theme}
                                    />
                                </View>
                                <Text
                                    style={[
                                        styles.stepText,
                                        {
                                            color:
                                                step.status === 'completed' ||
                                                step.status === 'skipped'
                                                    ? theme.muted
                                                    : step.status === 'failed'
                                                      ? theme.danger
                                                      : theme.text,
                                            textDecorationLine:
                                                step.status === 'skipped' ? 'line-through' : 'none',
                                        },
                                    ]}
                                >
                                    {step.step}
                                </Text>
                            </View>
                        ))}
                    </ScrollView>
                ) : null}
            </Card>
        </Animated.View>
    );
};

const styles = StyleSheet.create({
    /**
     * The dock gutter is 16dp, shared with the goal bar, requests, status row, and timeline column.
     */
    dock: { marginHorizontal: mobileSpace.lg, marginTop: mobileSpace.sm, overflow: 'hidden' },
    header: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: mobileSpace.sm,
        // The header is the card's expand toggle; 48dp is the mobile minimum touch target.
        minHeight: mobileControl.row,
        paddingHorizontal: mobileSpace.md,
    },
    label: { ...mobileType.meta, fontWeight: '600' },
    current: { ...mobileType.meta, flex: 1, minWidth: 0 },
    segments: { alignItems: 'center', flexDirection: 'row', gap: mobileSpace.xxs },
    segment: { borderRadius: mobileSpace.xxs, height: 4, width: 10 },
    count: { ...mobileType.meta, fontVariant: ['tabular-nums'] },
    chevronOpen: { transform: [{ rotate: '180deg' }] },
    steps: {
        flexGrow: 0,
        maxHeight: 240,
        paddingBottom: mobileSpace.sm,
        paddingHorizontal: mobileSpace.md,
    },
    explanation: { ...mobileType.meta, marginBottom: mobileSpace.xs },
    step: {
        alignItems: 'flex-start',
        flexDirection: 'row',
        gap: mobileSpace.sm,
        paddingVertical: mobileSpace.xxs,
    },
    glyph: { alignItems: 'center', height: 19, justifyContent: 'center', width: 16 },
    stepText: { ...mobileType.meta, flex: 1 },
});
/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
