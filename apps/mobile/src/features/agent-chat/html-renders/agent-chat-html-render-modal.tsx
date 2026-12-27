/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { useEffect, useMemo, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

import type { AgentChatHtmlRenderReference } from '@caxri/protocol';
import { buildMobileHtmlRenderOuterDocument } from '@caxri/protocol';
import * as Crypto from 'expo-crypto';
import { X } from 'lucide-react-native';

import { IconButton } from '../../../components/icon-button';
import { ScreenState } from '../../../components/screen-state';
import { Spinner } from '../../../components/spinner';
import { useTranslation } from '../../../i18n';
import { mobileSpace, mobileType } from '../../../theme/scale';
import type { MobileTheme } from '../../../theme/tokens';
import { useMobileClient } from '../../connection/mobile-client-provider';
import { bytesToHex, loadMobileChatHtmlRender } from './agent-chat-html-render-loader';
import { buildMobileHtmlRenderThemePayload } from './mobile-html-render-theme';

type LoadState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'offline' }
    | { status: 'missing' }
    | { status: 'error' }
    | { status: 'ready'; html: string; instanceId: string };

const MAX_RENDER_PROCESS_RELOADS = 1;

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
    const buffer = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, new Uint8Array(bytes));
    return bytesToHex(new Uint8Array(buffer));
};

const isAllowedFrameUrl = (url: string): boolean =>
    url === 'about:blank' || url.startsWith('about:srcdoc');

const HtmlRenderModalBody = ({
    generation,
    onReconnect,
    onRenderProcessGone,
    onRetry,
    outerDocument,
    state,
    theme,
}: {
    generation: number;
    onReconnect: () => void;
    onRenderProcessGone: () => void;
    onRetry: () => void;
    outerDocument: string | null;
    state: LoadState;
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
                onRenderProcessGone={onRenderProcessGone}
                onShouldStartLoadWithRequest={(request_) => isAllowedFrameUrl(request_.url)}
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
    const titleKey =
        state.status === 'offline'
            ? 'chat.htmlRender.offlineTitle'
            : state.status === 'missing'
              ? 'chat.htmlRender.unavailableTitle'
              : 'chat.htmlRender.loadFailedTitle';
    const detailKey =
        state.status === 'offline'
            ? 'chat.htmlRender.offline'
            : state.status === 'missing'
              ? 'chat.htmlRender.unavailable'
              : 'chat.htmlRender.loadFailed';
    return (
        <View style={styles.center}>
            <ScreenState
                actionLabel={
                    state.status === 'missing'
                        ? undefined
                        : t(
                              state.status === 'offline'
                                  ? 'sessions.banner.reconnectNow'
                                  : 'chat.htmlRender.retry',
                          )
                }
                detail={t(detailKey)}
                kind={
                    state.status === 'missing'
                        ? 'empty'
                        : state.status === 'offline'
                          ? 'offline'
                          : 'error'
                }
                onAction={
                    state.status === 'missing'
                        ? undefined
                        : state.status === 'offline'
                          ? onReconnect
                          : onRetry
                }
                testID="agent-chat-html-render-state"
                theme={theme}
                title={t(titleKey)}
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
    const { connectionScopeKey, request, retryConnection, status } = useMobileClient();
    const [attempt, setAttempt] = useState(0);
    const [generation, setGeneration] = useState(0);
    const [crashCount, setCrashCount] = useState(0);
    const [asyncState, setAsyncState] = useState<{ key: string; state: LoadState }>();

    const { renderId } = render;
    const canFetch = Boolean(terminalId && connectionScopeKey !== null && status === 'connected');
    const requestKey = canFetch
        ? `${connectionScopeKey}:${terminalId}:${renderId}:${attempt}`
        : null;

    useEffect(() => {
        if (!requestKey || !terminalId) return;
        const controller = new AbortController();
        void loadMobileChatHtmlRender({
            readChunk: (chunkIndex) =>
                request('mobile.agentChat.readHtmlRender', {
                    terminalId,
                    renderId,
                    chunkIndex,
                }),
            sha256Hex,
            signal: controller.signal,
        })
            .then((loaded) => {
                if (controller.signal.aborted) return;
                if (!loaded) {
                    setAsyncState({ key: requestKey, state: { status: 'missing' } });
                    return;
                }
                setAsyncState({
                    key: requestKey,
                    state: {
                        status: 'ready',
                        html: loaded.html,
                        instanceId: `${loaded.renderId}-${Date.now()}`,
                    },
                });
            })
            .catch(() => {
                if (controller.signal.aborted) return;
                setAsyncState({ key: requestKey, state: { status: 'error' } });
            });
        return () => controller.abort();
    }, [renderId, request, requestKey, terminalId]);

    const state = useMemo<LoadState>(
        () =>
            !canFetch || requestKey === null
                ? { status: 'offline' }
                : asyncState?.key === requestKey
                  ? asyncState.state
                  : { status: 'loading' },
        [asyncState, canFetch, requestKey],
    );

    const outerDocument = useMemo(() => {
        if (state.status !== 'ready') return null;
        return buildMobileHtmlRenderOuterDocument({
            title: render.title,
            html: state.html,
            instanceId: state.instanceId,
            theme: buildMobileHtmlRenderThemePayload(theme),
        });
    }, [render.title, state, theme]);

    const handleRenderProcessGone = (): void => {
        if (crashCount < MAX_RENDER_PROCESS_RELOADS) {
            setCrashCount((current) => current + 1);
            setGeneration((current) => current + 1);
            return;
        }
        if (requestKey) setAsyncState({ key: requestKey, state: { status: 'error' } });
    };

    const handleRetry = (): void => {
        setCrashCount(0);
        setGeneration(0);
        setAttempt((current) => current + 1);
    };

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
                onReconnect={retryConnection}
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
 * Fullscreen modal that fetches one immutable HTML card in integrity-checked chunks and displays it inside an offline
 * double-sandboxed WebView with no native bridge.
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
