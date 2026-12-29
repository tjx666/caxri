import type { RefObject } from 'react';
import type { HostInstance, LayoutChangeEvent } from 'react-native';
import { StyleSheet, Text, View } from 'react-native';

import { mobileSpace, mobileType } from '../theme/scale';
import type { MobileTheme } from '../theme/tokens';
import { Button } from './button';
import { Spinner } from './spinner';

const styles = StyleSheet.create({
    banner: {
        alignItems: 'center',
        borderBottomWidth: 1,
        flexDirection: 'row',
        gap: mobileSpace.md,
        paddingHorizontal: mobileSpace.lg,
        paddingVertical: mobileSpace.sm,
    },
    bannerStacked: {
        alignItems: 'stretch',
        flexDirection: 'column',
        gap: mobileSpace.sm,
    },
    messageRow: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: mobileSpace.md,
    },
    actionsRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: mobileSpace.sm,
        justifyContent: 'flex-end',
    },
    text: { ...mobileType.meta, flex: 1 },
    button: { minWidth: 72 },
});

/**
 * The one state notice across the top of a screen or Session segment (stale connection, failed or handed-off Agent,
 * usage guard, update available), with an optional separate action button. The sentence itself is never the button, so
 * the action keeps a full touch target and a short accessible name. A screen shows at most one at a time: the most
 * severe state wins and the rest wait, so notices never stack above the content. When two actions are present, the
 * message spans the full width above right-aligned buttons so narrow screens never wrap text into orphan characters.
 */
export const NoticeBanner = ({
    actionLabel,
    actionTestID,
    bannerRef,
    isBusy,
    message,
    onAction,
    onLayout,
    onSecondaryAction,
    secondaryActionLabel,
    secondaryActionTestID,
    testID,
    theme,
    tone,
}: {
    actionLabel?: string;
    /**
     * Overrides the action's default `${testID}-action`, for a button whose id outlived a renamed banner.
     */
    actionTestID?: string;
    /**
     * Optional ref forwarded directly to the banner root view for window-bounds diagnostics.
     */
    bannerRef?: RefObject<HostInstance | null>;
    isBusy?: boolean;
    message: string;
    onAction?: () => void;
    /**
     * Optional layout observer forwarded directly to the banner root view.
     */
    onLayout?: (event: LayoutChangeEvent) => void;
    /**
     * A quieter companion to the action, such as `Later` beside `Update`. Drawn before the main action.
     */
    onSecondaryAction?: () => void;
    secondaryActionLabel?: string;
    secondaryActionTestID?: string;
    testID: string;
    theme: MobileTheme;
    tone: 'danger' | 'muted' | 'warning';
}) => {
    const hasSecondaryAction = Boolean(secondaryActionLabel && onSecondaryAction);
    const hasPrimaryAction = Boolean(actionLabel && onAction);
    const isStacked = hasSecondaryAction && hasPrimaryAction;
    const secondaryButton = hasSecondaryAction ? (
        <Button
            label={secondaryActionLabel!}
            onPress={onSecondaryAction!}
            style={styles.button}
            testID={secondaryActionTestID ?? `${testID}-secondary-action`}
            theme={theme}
            variant="outline"
        />
    ) : null;
    const primaryButton = hasPrimaryAction ? (
        <Button
            isBusy={isBusy}
            label={actionLabel!}
            onPress={onAction!}
            style={styles.button}
            testID={actionTestID ?? `${testID}-action`}
            theme={theme}
            variant="secondary"
        />
    ) : null;
    return (
        <View
            accessibilityRole={tone === 'muted' ? undefined : 'alert'}
            onLayout={onLayout}
            ref={bannerRef}
            style={[
                styles.banner,
                isStacked ? styles.bannerStacked : null,
                { borderColor: theme.border },
            ]}
            testID={testID}
        >
            {isStacked ? (
                <>
                    <View style={styles.messageRow}>
                        <Text style={[styles.text, { color: theme[tone] }]}>{message}</Text>
                    </View>
                    <View style={styles.actionsRow}>
                        {secondaryButton}
                        {primaryButton}
                    </View>
                </>
            ) : (
                <>
                    {isBusy && !actionLabel ? <Spinner color={theme[tone]} /> : null}
                    <Text style={[styles.text, { color: theme[tone] }]}>{message}</Text>
                    {secondaryButton}
                    {primaryButton}
                </>
            )}
        </View>
    );
};
