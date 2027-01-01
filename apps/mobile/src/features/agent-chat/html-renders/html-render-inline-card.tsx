/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { WebViewMessageEvent } from 'react-native-webview';
import { WebView } from 'react-native-webview';

import type { AgentChatHtmlRenderReference } from '@caxri/protocol';
import {
    buildMobileHtmlRenderOuterDocument,
    createHtmlRenderHeightFollower,
} from '@caxri/protocol';
import { CircleAlert, LayoutTemplate, Maximize2, WifiOff } from 'lucide-react-native';

import { Button } from '../../../components/button';
import { Card } from '../../../components/card';
import { IconButton } from '../../../components/icon-button';
import { Spinner } from '../../../components/spinner';
import { useTranslation } from '../../../i18n';
import { mobileSpace, mobileType } from '../../../theme/scale';
import type { MobileTheme } from '../../../theme/tokens';
import { useMobileClient } from '../../connection/mobile-client-provider';
import { htmlRenderCacheKey, mobileHtmlRenderCache } from './agent-chat-html-render-loader';
import type { HtmlRenderLoadState } from './agent-chat-html-render-state';
import {
    htmlRenderListSubtitleKey,
    isAllowedHtmlRenderFrameUrl,
    resolveHtmlRenderStateCopy,
} from './agent-chat-html-render-state';
import {
    clampMobileInlineHtmlRenderHeight,
    MOBILE_HTML_RENDER_MAX_INLINE_HEIGHT,
    mobileHtmlRenderHeightCache,
    mobileHtmlRenderInlinePool,
    parseMobileHtmlRenderBridgeHeight,
} from './inline-pool';
import { buildMobileHtmlRenderThemePayload } from './mobile-html-render-theme';
import { useHtmlRenderContent } from './use-html-render-content';

const LOADING_MAX_HEIGHT = 140;

const subscribeInlinePool = (listener: () => void): (() => void) =>
    mobileHtmlRenderInlinePool.subscribe(listener);

const HtmlRenderInlineBody = ({
    generation,
    height,
    isReconnecting,
    isScrollable,
    onMessage,
    onReconnect,
    onRenderProcessGone,
    onRetry,
    outerDocument,
    renderId,
    state,
    theme,
}: {
    generation: number;
    height: number;
    isReconnecting: boolean;
    isScrollable: boolean;
    onMessage: (event: WebViewMessageEvent) => void;
    onReconnect: () => void;
    onRenderProcessGone: () => void;
    onRetry: () => void;
    outerDocument: string | null;
    renderId: string;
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
                nestedScrollEnabled={isScrollable}
                onContentProcessDidTerminate={onRenderProcessGone}
                onMessage={onMessage}
                onRenderProcessGone={onRenderProcessGone}
                onShouldStartLoadWithRequest={(request_) =>
                    isAllowedHtmlRenderFrameUrl(request_.url)
                }
                originWhitelist={['about:*']}
                scrollEnabled={isScrollable}
                setSupportMultipleWindows={false}
                source={{ html: outerDocument }}
                style={[styles.webview, { backgroundColor: theme.background, height }]}
                testID={`agent-chat-html-render-inline-webview-${renderId}`}
            />
        );
    }
    if (state.status === 'loading' || state.status === 'idle') {
        return (
            <View
                style={[
                    styles.loadingBox,
                    {
                        backgroundColor: theme.background,
                        height: Math.min(height, LOADING_MAX_HEIGHT),
                    },
                ]}
                testID={`agent-chat-html-render-loading-${renderId}`}
            >
                <Spinner color={theme.primary} size={22} />
                <Text style={[styles.statusText, { color: theme.muted }]}>
                    {t('chat.htmlRender.loading')}
                </Text>
            </View>
        );
    }
    const copy = resolveHtmlRenderStateCopy(state.status === 'ready' ? 'error' : state.status);
    const onAction =
        copy.kind === 'offline' ? onReconnect : copy.kind === 'error' ? onRetry : undefined;
    const StatusIcon = copy.kind === 'offline' ? WifiOff : CircleAlert;
    const iconColor = copy.kind === 'error' ? theme.danger : theme.muted;
    return (
        <View
            style={[styles.statusBox, { backgroundColor: theme.background }]}
            testID={`agent-chat-html-render-inline-state-${renderId}`}
        >
            <View style={styles.statusRow}>
                <StatusIcon color={iconColor} size={16} />
                <Text style={[styles.statusDetail, { color: theme.muted }]}>
                    {t(copy.detailKey)}
                </Text>
            </View>
            {onAction && copy.actionKey ? (
                <Button
                    isBusy={copy.kind === 'offline' && isReconnecting}
                    label={t(copy.actionKey)}
                    onPress={onAction}
                    testID={`agent-chat-html-render-inline-action-${renderId}`}
                    theme={theme}
                    variant="secondary"
                />
            ) : null}
        </View>
    );
};

/**
 * Controlled inline HTML visual card inside the scrolling Chat timeline. At most `MOBILE_HTML_RENDER_MAX_INLINE_SLOTS`
 * cards mount a live sandboxed WebView simultaneously; older cards stay lightweight tap-to-preview rows while keeping
 * one-tap fullscreen expansion in the header.
 */
export const HtmlRenderInlineCard = ({
    onOpenFullscreen,
    render,
    terminalId,
    theme,
}: {
    onOpenFullscreen: () => void;
    render: AgentChatHtmlRenderReference;
    terminalId: string | undefined;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const { connectionScopeKey, status } = useMobileClient();
    const cacheKey = htmlRenderCacheKey(connectionScopeKey, terminalId, render.renderId);
    const slotKey = cacheKey ?? render.renderId;
    const isActive = useSyncExternalStore(
        subscribeInlinePool,
        () => mobileHtmlRenderInlinePool.isActive(slotKey),
        () => false,
    );

    useEffect(() => {
        mobileHtmlRenderInlinePool.claim(slotKey);
        return () => {
            mobileHtmlRenderInlinePool.release(slotKey);
        };
    }, [slotKey]);

    const {
        generation,
        handleRenderProcessGone,
        handleRetry,
        isCached,
        isReconnecting,
        onReconnect,
        state,
    } = useHtmlRenderContent({
        enabled: isActive,
        render,
        terminalId,
    });

    const initialMetrics = useMemo(() => {
        const remembered = mobileHtmlRenderHeightCache.get(slotKey);
        if (remembered) return remembered;
        return {
            height: clampMobileInlineHtmlRenderHeight(render.height),
            isScrollable:
                render.height !== undefined && render.height > MOBILE_HTML_RENDER_MAX_INLINE_HEIGHT,
        };
    }, [render.height, slotKey]);

    const [metrics, setMetrics] = useState<{
        height: number;
        isScrollable: boolean;
        key: string;
    }>(() => ({ ...initialMetrics, key: slotKey }));
    const activeHeight = metrics.key === slotKey ? metrics.height : initialMetrics.height;
    const isScrollable =
        metrics.key === slotKey ? metrics.isScrollable : initialMetrics.isScrollable;

    const followerReference = useRef<{
        follower: (reported: number, now: number) => number;
        instanceId: string;
    } | null>(null);

    const outerDocument = useMemo(() => {
        if (!isActive || state.status !== 'ready') return null;
        return buildMobileHtmlRenderOuterDocument({
            title: render.title,
            html: state.html,
            instanceId: state.instanceId,
            theme: buildMobileHtmlRenderThemePayload(theme),
            reportHeight: true,
        });
    }, [isActive, render.title, state, theme]);

    const handleMessage = (event: WebViewMessageEvent): void => {
        if (state.status !== 'ready') return;
        const reported = parseMobileHtmlRenderBridgeHeight(
            event.nativeEvent.data,
            state.instanceId,
        );
        if (reported === undefined) return;
        const currentFollower =
            followerReference.current?.instanceId === state.instanceId
                ? followerReference.current.follower
                : createHtmlRenderHeightFollower();
        followerReference.current = {
            follower: currentFollower,
            instanceId: state.instanceId,
        };
        const followed = currentFollower(reported, Date.now());
        const nextHeight = clampMobileInlineHtmlRenderHeight(followed);
        const isNextScrollable = followed > MOBILE_HTML_RENDER_MAX_INLINE_HEIGHT;
        mobileHtmlRenderHeightCache.set(slotKey, {
            height: nextHeight,
            isScrollable: isNextScrollable,
        });
        setMetrics((current) =>
            current.key === slotKey &&
            current.height === nextHeight &&
            current.isScrollable === isNextScrollable
                ? current
                : { height: nextHeight, isScrollable: isNextScrollable, key: slotKey },
        );
    };

    const isConnected = status === 'connected';
    const hasCachedCard = isCached || (cacheKey !== null && mobileHtmlRenderCache.has(cacheKey));

    return (
        <Card padded={false} testID={`agent-chat-html-render-${render.renderId}`} theme={theme}>
            <View style={[styles.header, { borderBottomColor: theme.border }]}>
                <LayoutTemplate color={theme.muted} size={15} />
                <Text numberOfLines={1} style={[styles.title, { color: theme.text }]}>
                    {render.title}
                </Text>
                <IconButton
                    accessibilityLabel={t('chat.htmlRender.openFullscreen', {
                        title: render.title,
                    })}
                    color={theme.muted}
                    icon={Maximize2}
                    onPress={onOpenFullscreen}
                    size={16}
                    testID={`agent-chat-html-render-expand-${render.renderId}`}
                    theme={theme}
                    variant="toolbar"
                />
            </View>
            {isActive ? (
                <HtmlRenderInlineBody
                    generation={generation}
                    height={activeHeight}
                    isReconnecting={isReconnecting}
                    isScrollable={isScrollable}
                    onMessage={handleMessage}
                    onReconnect={onReconnect}
                    onRenderProcessGone={handleRenderProcessGone}
                    onRetry={handleRetry}
                    outerDocument={outerDocument}
                    renderId={render.renderId}
                    state={state}
                    theme={theme}
                />
            ) : (
                <Pressable
                    accessibilityLabel={t('chat.htmlRender.openCard', { title: render.title })}
                    accessibilityRole="button"
                    onPress={() => mobileHtmlRenderInlinePool.claim(slotKey)}
                    style={({ pressed }) => [
                        styles.placeholder,
                        { backgroundColor: pressed ? theme.elevated : theme.background },
                    ]}
                    testID={`agent-chat-html-render-placeholder-${render.renderId}`}
                >
                    <Text
                        numberOfLines={1}
                        style={[styles.placeholderText, { color: theme.muted }]}
                    >
                        {t(
                            hasCachedCard || isConnected
                                ? 'chat.htmlRender.tapToPreview'
                                : htmlRenderListSubtitleKey({
                                      isCached: false,
                                      isConnected: false,
                                  }),
                        )}
                    </Text>
                </Pressable>
            )}
        </Card>
    );
};

const styles = StyleSheet.create({
    header: {
        alignItems: 'center',
        borderBottomWidth: 1,
        flexDirection: 'row',
        gap: mobileSpace.sm,
        minHeight: 44,
        paddingLeft: mobileSpace.md,
        paddingRight: mobileSpace.xxs,
    },
    title: { ...mobileType.body, flex: 1, fontWeight: '600' },
    webview: { width: '100%' },
    loadingBox: {
        alignItems: 'center',
        gap: mobileSpace.sm,
        justifyContent: 'center',
        paddingHorizontal: mobileSpace.md,
    },
    statusBox: {
        gap: mobileSpace.sm,
        padding: mobileSpace.md,
    },
    statusRow: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: mobileSpace.sm,
    },
    statusDetail: { ...mobileType.caption, flex: 1 },
    statusText: mobileType.caption,
    placeholder: {
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 52,
        paddingHorizontal: mobileSpace.md,
        paddingVertical: mobileSpace.sm,
    },
    placeholderText: mobileType.caption,
});
/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
