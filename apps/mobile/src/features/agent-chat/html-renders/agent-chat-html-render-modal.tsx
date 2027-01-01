/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { useMemo } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

import type { AgentChatHtmlRenderReference } from '@caxri/protocol';
import { buildMobileHtmlRenderOuterDocument } from '@caxri/protocol';
import { X } from 'lucide-react-native';

import { IconButton } from '../../../components/icon-button';
import { ScreenState } from '../../../components/screen-state';
import { Spinner } from '../../../components/spinner';
import { useTranslation } from '../../../i18n';
import { mobileSpace, mobileType } from '../../../theme/scale';
import type { MobileTheme } from '../../../theme/tokens';
import type { HtmlRenderLoadState } from './agent-chat-html-render-state';
import {
    isAllowedHtmlRenderFrameUrl,
    resolveHtmlRenderStateCopy,
} from './agent-chat-html-render-state';
import { buildMobileHtmlRenderThemePayload } from './mobile-html-render-theme';
import { useHtmlRenderContent } from './use-html-render-content';

const HtmlRenderModalBody = ({
    generation,
    isReconnecting,
    onReconnect,
    onRenderProcessGone,
    onRetry,
    outerDocument,
    state,
    theme,
}: {
    generation: number;
    isReconnecting: boolean;
    onReconnect: () => void;
    onRenderProcessGone: () => void;
    onRetry: () => void;
    outerDocument: string | null;
    state: HtmlRenderLoadState;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    if (outerDocument && state.status === 'ready') {
        return (
            <WebView
                allowFileAccess={false}
                allowUniversalAccessFromFileURLs={false}
                domStorageEnabled={false}
                javaScriptCanOpenWindowsAutomatically={false}
                javaScriptEnabled
                key={`${state.instanceId}:${generation}`}
                onContentProcessDidTerminate={onRenderProcessGone}
                onRenderProcessGone={onRenderProcessGone}
                onShouldStartLoadWithRequest={(request_) =>
                    isAllowedHtmlRenderFrameUrl(request_.url)
                }
                originWhitelist={['about:*']}
                setSupportMultipleWindows={false}
                source={{ html: outerDocument }}
                style={[styles.webview, { backgroundColor: theme.background }]}
                testID="agent-chat-html-render-webview"
            />
        );
    }
    if (state.status === 'loading' || state.status === 'idle') {
        return (
            <View style={styles.center}>
                <Spinner color={theme.primary} size={28} />
                <Text style={[styles.statusText, { color: theme.muted }]}>
                    {t('chat.htmlRender.loading')}
                </Text>
            </View>
        );
    }
    const copy = resolveHtmlRenderStateCopy(state.status === 'ready' ? 'error' : state.status);
    const onAction =
        copy.kind === 'offline' ? onReconnect : copy.kind === 'error' ? onRetry : undefined;
    return (
        <View style={styles.center}>
            <ScreenState
                actionLabel={copy.actionKey ? t(copy.actionKey) : undefined}
                detail={t(copy.detailKey)}
                isActionBusy={copy.kind === 'offline' && isReconnecting}
                kind={copy.kind}
                onAction={onAction}
                testID="agent-chat-html-render-state"
                theme={theme}
                title={t(copy.titleKey)}
            />
        </View>
    );
};

/**
 * Inner viewer keyed by `renderId`, so closing or switching cards resets fetch state, crash count, and reload
 * generation cleanly.
 */
const HtmlRenderModalContent = ({
    onClose,
    render,
    terminalId,
    theme,
}: {
    onClose: () => void;
    render: AgentChatHtmlRenderReference;
    terminalId: string | undefined;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const { generation, handleRenderProcessGone, handleRetry, isReconnecting, onReconnect, state } =
        useHtmlRenderContent({
            enabled: true,
            render,
            terminalId,
        });

    const outerDocument = useMemo(() => {
        if (state.status !== 'ready') return null;
        return buildMobileHtmlRenderOuterDocument({
            title: render.title,
            html: state.html,
            instanceId: state.instanceId,
            theme: buildMobileHtmlRenderThemePayload(theme),
        });
    }, [render.title, state, theme]);

    return (
        <SafeAreaView
            edges={['top', 'right', 'bottom', 'left']}
            style={[styles.root, { backgroundColor: theme.background }]}
            testID="agent-chat-html-render-modal"
        >
            <View
                style={[
                    styles.header,
                    { backgroundColor: theme.surface, borderBottomColor: theme.border },
                ]}
            >
                <Text numberOfLines={1} style={[styles.title, { color: theme.text }]}>
                    {render.title}
                </Text>
                <IconButton
                    accessibilityLabel={t('chat.htmlRender.close')}
                    icon={X}
                    onPress={onClose}
                    testID="agent-chat-html-render-close"
                    theme={theme}
                />
            </View>
            <HtmlRenderModalBody
                generation={generation}
                isReconnecting={isReconnecting}
                onReconnect={onReconnect}
                onRenderProcessGone={handleRenderProcessGone}
                onRetry={handleRetry}
                outerDocument={outerDocument}
                state={state}
                theme={theme}
            />
        </SafeAreaView>
    );
};

/**
 * Fullscreen modal that fetches one immutable HTML card in integrity-checked chunks (reusing any snapshot already
 * cached by the inline card) and displays it inside an offline double-sandboxed WebView with no native bridge.
 */
export const AgentChatHtmlRenderModal = ({
    onClose,
    render,
    terminalId,
    theme,
}: {
    onClose: () => void;
    render: AgentChatHtmlRenderReference | null;
    terminalId: string | undefined;
    theme: MobileTheme;
}) => (
    <Modal
        animationType="slide"
        onRequestClose={onClose}
        presentationStyle="fullScreen"
        visible={render !== null}
    >
        {render ? (
            <HtmlRenderModalContent
                key={render.renderId}
                onClose={onClose}
                render={render}
                terminalId={terminalId}
                theme={theme}
            />
        ) : null}
    </Modal>
);

const styles = StyleSheet.create({
    root: { flex: 1 },
    header: {
        alignItems: 'center',
        borderBottomWidth: 1,
        flexDirection: 'row',
        gap: mobileSpace.sm,
        minHeight: 52,
        paddingLeft: mobileSpace.lg,
        paddingRight: mobileSpace.xs,
    },
    title: { ...mobileType.body, flex: 1, fontWeight: '600' },
    webview: { flex: 1 },
    center: { alignItems: 'center', flex: 1, gap: mobileSpace.md, justifyContent: 'center' },
    statusText: mobileType.caption,
});
/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
