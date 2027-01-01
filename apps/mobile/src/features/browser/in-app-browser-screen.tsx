/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import type { ComponentType, RefObject } from 'react';
import { useCallback, useRef, useState } from 'react';
import type { HostInstance } from 'react-native';
import { BackHandler, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { WebViewNavigation } from 'react-native-webview';
import { WebView } from 'react-native-webview';

import * as Clipboard from 'expo-clipboard';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { LucideProps } from 'lucide-react-native';
import {
    ArrowLeft,
    Copy,
    Ellipsis,
    ExternalLink,
    Lock,
    RotateCw,
    Share2,
    X,
} from 'lucide-react-native';

import { IconButton } from '../../components/icon-button';
import { PopoverMenu } from '../../components/popover-menu';
import { ScreenState } from '../../components/screen-state';
import { Spinner } from '../../components/spinner';
import { showToast } from '../../components/toast-store';
import { usePopoverAnchor } from '../../components/use-popover-anchor';
import { useTranslation } from '../../i18n';
import { openExternalLink } from '../../lib/open-external-link';
import {
    mobileControl,
    mobileRadius,
    mobileSpace,
    mobileType,
    PRESSED_OPACITY,
} from '../../theme/scale';
import type { MobileTheme } from '../../theme/tokens';
import { useMobileTheme } from '../../theme/use-mobile-theme';
import {
    browserDisplayHost,
    browserNavigation,
    browserPageLabel,
    browserPillTitle,
    browserResumeUrl,
    isSecurePage,
} from './browser-url';
import { useBrowserInitialTarget } from './hooks/use-browser-initial-target';

/**
 * What a browser paints behind a page that sets no background of its own (the CSS canvas default). The app's dark theme
 * there would leave such a page's default black text unreadable.
 */
const PAGE_CANVAS = '#ffffff';
/**
 * Lifts the 36dp address pill to the 48dp minimum vertical touch target inside the 48dp docked toolbar.
 */
const PILL_HIT_SLOP = { bottom: 6, top: 6 } as const;

interface PageState {
    canGoBack: boolean;
    isLoading: boolean;
    title: string;
    url: string;
}

const resolveBrowserChrome = (input: {
    hasLoadFailed: boolean;
    initialUrl: string;
    isReady: boolean;
    label: string | undefined;
    page: PageState;
    recoveredUrl: string | null;
}) => {
    const currentUrl =
        input.page.url === 'about:blank' && input.initialUrl !== 'about:blank'
            ? input.initialUrl
            : input.page.url;
    const host = input.isReady
        ? (browserPageLabel(input.label, input.initialUrl, currentUrl) ??
          browserDisplayHost(currentUrl))
        : (input.label ?? '');
    const title = input.isReady
        ? browserPillTitle(
              { ...input.page, hasLoadFailed: input.hasLoadFailed, url: currentUrl },
              host,
          )
        : host;
    return {
        currentUrl,
        host,
        sourceUrl: input.recoveredUrl ?? input.initialUrl,
        title,
    };
};

const MenuAction = ({
    icon: Icon,
    label,
    onPress,
    testID,
    theme,
}: {
    icon: ComponentType<LucideProps>;
    label: string;
    onPress: () => void;
    testID: string;
    theme: MobileTheme;
}) => (
    <Pressable
        accessibilityRole="button"
        onPress={onPress}
        style={({ pressed }) => [styles.menuAction, pressed && { backgroundColor: theme.elevated }]}
        testID={testID}
    >
        <Icon color={theme.muted} size={18} />
        <Text style={[styles.menuActionText, { color: theme.text }]}>{label}</Text>
    </Pressable>
);

const BrowserToolbar = ({
    bottomInset,
    canGoBack,
    currentUrl,
    isMenuOpen,
    isPageLoading,
    isReady,
    menuAnchor,
    onBack,
    onClose,
    onOpenMenu,
    onReloadOrStop,
    theme,
    title,
}: {
    bottomInset: number;
    canGoBack: boolean;
    currentUrl: string;
    isMenuOpen: boolean;
    isPageLoading: boolean;
    isReady: boolean;
    menuAnchor: RefObject<HostInstance | null>;
    onBack: () => void;
    onClose: () => void;
    onOpenMenu: () => void;
    onReloadOrStop: () => void;
    theme: MobileTheme;
    title: string;
}) => {
    const { t } = useTranslation();
    const isStopAction = isReady && isPageLoading;
    return (
        <View
            style={[
                styles.toolbar,
                {
                    backgroundColor: theme.background,
                    borderTopColor: theme.border,
                    paddingBottom: bottomInset,
                },
            ]}
            testID="in-app-browser-toolbar"
        >
            <View style={styles.toolbarRow}>
                <IconButton
                    accessibilityLabel={t('browser.close')}
                    icon={X}
                    onPress={onClose}
                    size={20}
                    testID="in-app-browser-close"
                    theme={theme}
                    variant="toolbar"
                />
                {canGoBack ? (
                    <IconButton
                        accessibilityLabel={t('browser.back')}
                        icon={ArrowLeft}
                        onPress={onBack}
                        size={20}
                        testID="in-app-browser-back"
                        theme={theme}
                        variant="toolbar"
                    />
                ) : null}
                <View
                    collapsable={false}
                    ref={menuAnchor}
                    style={[
                        styles.pill,
                        { backgroundColor: theme.surface, borderColor: theme.border },
                    ]}
                >
                    <Pressable
                        accessibilityHint={t('browser.menuHint')}
                        accessibilityLabel={`${t('browser.menu')}: ${title}`}
                        accessibilityRole="button"
                        accessibilityState={{ disabled: !isReady, expanded: isMenuOpen }}
                        disabled={!isReady}
                        hitSlop={PILL_HIT_SLOP}
                        onPress={onOpenMenu}
                        style={({ pressed }) => [
                            styles.pillButton,
                            !isReady && styles.pillDisabled,
                            pressed && { opacity: PRESSED_OPACITY },
                        ]}
                        testID="in-app-browser-menu"
                    >
                        {isSecurePage(currentUrl) ? <Lock color={theme.muted} size={13} /> : null}
                        <Text numberOfLines={1} style={[styles.pillText, { color: theme.text }]}>
                            {title}
                        </Text>
                        <Ellipsis color={theme.muted} size={18} />
                    </Pressable>
                </View>
                <IconButton
                    accessibilityLabel={t(isStopAction ? 'browser.stop' : 'browser.reload')}
                    disabled={!isReady}
                    icon={isStopAction ? X : RotateCw}
                    onPress={onReloadOrStop}
                    size={20}
                    testID="in-app-browser-reload"
                    theme={theme}
                    variant="toolbar"
                />
            </View>
        </View>
    );
};

/**
 * A web page shown over the app: the page sits above a docked bottom toolbar so fixed or sticky page footers and bottom
 * actions are never covered. The toolbar closes the browser, goes back when history exists, names the page with a menu
 * for copy/share/open-elsewhere, and reloads. Closing returns to the screen underneath exactly where it was, because
 * the route is pushed over it rather than replacing it.
 *
 * The page is an ordinary website, so the WebView keeps its own cookies and storage (a sign-in persists) but gets no
 * bridge into the app: no injected script and no message handler. Navigations to a non-web scheme leave for the app the
 * system assigns.
 */
export const InAppBrowserScreen = () => {
    const theme = useMobileTheme();
    const { t } = useTranslation();
    const insets = useSafeAreaInsets();
    const {
        label,
        previewOpenId,
        url: routeUrl,
    } = useLocalSearchParams<{
        label?: string;
        previewOpenId?: string;
        url?: string;
    }>();
    const close = useCallback(() => {
        if (router.canGoBack()) router.back();
    }, []);
    const initialTarget = useBrowserInitialTarget({
        initialUrl: routeUrl,
        previewOpenId,
    });
    const isReady = initialTarget.status === 'ready';
    const initialUrl = isReady ? initialTarget.url : 'about:blank';
    const webview = useRef<WebView>(null);
    const [page, setPage] = useState<PageState>({
        canGoBack: false,
        isLoading: true,
        title: '',
        url: initialUrl,
    });
    const [progress, setProgress] = useState(0);
    /**
     * True from a failed load until the next one starts; the pill must not show Chromium's error page title meanwhile.
     */
    const [hasLoadFailed, setHasLoadFailed] = useState(false);
    /**
     * Remounts the WebView after Android kills its renderer, as the Terminal does.
     */
    const [generation, setGeneration] = useState(0);
    /**
     * Override URL loaded after a renderer death; otherwise the WebView loads `initialUrl` once resolved.
     */
    const [recoveredUrl, setRecoveredUrl] = useState<string | null>(null);
    const isPageLoading = initialTarget.status === 'pending' || (isReady && page.isLoading);
    const { currentUrl, host, sourceUrl, title } = resolveBrowserChrome({
        hasLoadFailed,
        initialUrl,
        isReady,
        label,
        page,
        recoveredUrl,
    });
    const menuAnchor = useRef<HostInstance>(null);
    const menu = usePopoverAnchor(menuAnchor, { side: 'above' });

    // Android Back walks the page's history first, then closes the browser like any other screen.
    useFocusEffect(
        useCallback(() => {
            if (!page.canGoBack) return;
            const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
                webview.current?.goBack();
                return true;
            });
            return () => subscription.remove();
        }, [page.canGoBack]),
    );

    const onNavigationStateChange = useCallback((navigation: WebViewNavigation) => {
        setPage({
            canGoBack: navigation.canGoBack,
            isLoading: navigation.loading,
            title: navigation.title,
            url: navigation.url,
        });
    }, []);
    const reloadOrStop = useCallback(() => {
        if (!isReady) return;
        if (page.isLoading) {
            webview.current?.stopLoading();
            return;
        }
        webview.current?.reload();
    }, [isReady, page.isLoading]);
    const runMenuAction = useCallback(
        (action: () => Promise<unknown> | void) => {
            menu.close();
            void action();
        },
        [menu],
    );

    return (
        <View
            style={[styles.root, { backgroundColor: theme.background, paddingTop: insets.top }]}
            testID="in-app-browser"
        >
            <View style={styles.content}>
                {isPageLoading && progress < 1 ? (
                    <View style={styles.progressTrack}>
                        <View
                            style={[
                                styles.progress,
                                {
                                    backgroundColor: theme.primary,
                                    width: `${Math.max(progress, 0.05) * 100}%`,
                                },
                            ]}
                        />
                    </View>
                ) : null}
                {isReady ? (
                    <WebView
                        key={generation}
                        ref={webview}
                        allowsBackForwardNavigationGestures
                        allowsInlineMediaPlayback
                        javaScriptCanOpenWindowsAutomatically={false}
                        onError={() => setHasLoadFailed(true)}
                        onLoadStart={() => setHasLoadFailed(false)}
                        onLoadProgress={(event) => setProgress(event.nativeEvent.progress)}
                        onNavigationStateChange={onNavigationStateChange}
                        onRenderProcessGone={() => {
                            setRecoveredUrl(browserResumeUrl(currentUrl, initialUrl));
                            setGeneration((current) => current + 1);
                        }}
                        onShouldStartLoadWithRequest={(request) => {
                            if (browserNavigation(request.url) === 'load') return true;
                            void openExternalLink(request.url);
                            return false;
                        }}
                        originWhitelist={['*']}
                        pullToRefreshEnabled
                        // The WebView swaps this in while its load has failed, so Chromium's own error page never shows.
                        renderError={() => (
                            <View
                                style={[styles.error, { backgroundColor: theme.background }]}
                                testID="in-app-browser-error"
                            >
                                <ScreenState
                                    actionLabel={t('browser.reload')}
                                    detail={t('browser.errorBody')}
                                    kind="error"
                                    onAction={() => webview.current?.reload()}
                                    testID="in-app-browser-error-state"
                                    theme={theme}
                                    title={t('browser.errorTitle')}
                                />
                            </View>
                        )}
                        setSupportMultipleWindows={false}
                        source={{ uri: sourceUrl }}
                        style={[styles.webview, { backgroundColor: PAGE_CANVAS }]}
                        testID="in-app-browser-webview"
                    />
                ) : initialTarget.status === 'pending' ? (
                    <View
                        style={[styles.stateCenter, { backgroundColor: theme.background }]}
                        testID="in-app-browser-starting"
                    >
                        <Spinner color={theme.primary} size={28} />
                        <Text style={[styles.stateText, { color: theme.muted }]}>
                            {t('browser.preview.starting')}
                        </Text>
                    </View>
                ) : (
                    <View
                        style={[styles.stateCenter, { backgroundColor: theme.background }]}
                        testID="in-app-browser-preview-error"
                    >
                        <ScreenState
                            actionLabel={initialTarget.retry ? t('common.retry') : undefined}
                            detail={t('browser.preview.openFailedBody')}
                            kind="error"
                            onAction={initialTarget.retry}
                            testID="in-app-browser-preview-error-state"
                            theme={theme}
                            title={t('browser.preview.openFailedTitle')}
                        />
                    </View>
                )}
            </View>
            <BrowserToolbar
                bottomInset={insets.bottom}
                canGoBack={page.canGoBack}
                currentUrl={currentUrl}
                isMenuOpen={menu.isOpen}
                isPageLoading={isPageLoading}
                isReady={isReady}
                menuAnchor={menuAnchor}
                onBack={() => webview.current?.goBack()}
                onClose={close}
                onOpenMenu={menu.open}
                onReloadOrStop={reloadOrStop}
                theme={theme}
                title={title}
            />
            <PopoverMenu
                closeLabel={t('browser.closeMenu')}
                onClose={menu.close}
                placement={menu.placement}
                theme={theme}
            >
                <Text numberOfLines={1} style={[styles.menuHost, { color: theme.muted }]}>
                    {host}
                </Text>
                <MenuAction
                    icon={Copy}
                    label={t('browser.copyLink')}
                    onPress={() =>
                        runMenuAction(async () => {
                            await Clipboard.setStringAsync(currentUrl);
                            showToast('success', t('browser.copied'));
                        })
                    }
                    testID="in-app-browser-copy"
                    theme={theme}
                />
                <MenuAction
                    icon={Share2}
                    label={t('browser.share')}
                    onPress={() =>
                        runMenuAction(() => Share.share({ message: currentUrl, url: currentUrl }))
                    }
                    testID="in-app-browser-share"
                    theme={theme}
                />
                <MenuAction
                    icon={ExternalLink}
                    label={t('browser.openExternal')}
                    onPress={() => runMenuAction(() => openExternalLink(currentUrl))}
                    testID="in-app-browser-open-external"
                    theme={theme}
                />
            </PopoverMenu>
        </View>
    );
};

const styles = StyleSheet.create({
    content: { flex: 1, minHeight: 0, overflow: 'hidden' },
    error: { ...StyleSheet.absoluteFill, justifyContent: 'center' },
    menuAction: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: mobileSpace.md,
        minHeight: mobileControl.row,
        paddingHorizontal: 14,
    },
    menuActionText: { ...mobileType.body },
    menuHost: {
        ...mobileType.caption,
        paddingBottom: mobileSpace.xs,
        paddingHorizontal: 14,
        paddingTop: mobileSpace.sm,
    },
    pill: {
        borderRadius: mobileRadius.pill,
        borderWidth: 1,
        flex: 1,
        height: 36,
    },
    pillButton: {
        alignItems: 'center',
        flex: 1,
        flexDirection: 'row',
        gap: 6,
        paddingHorizontal: mobileSpace.md,
    },
    pillDisabled: { opacity: 0.5 },
    pillText: { ...mobileType.meta, flex: 1 },
    progress: { height: 2 },
    progressTrack: { left: 0, position: 'absolute', right: 0, top: 0, zIndex: 1 },
    root: { flex: 1 },
    stateCenter: {
        alignItems: 'center',
        flex: 1,
        gap: mobileSpace.md,
        justifyContent: 'center',
    },
    stateText: mobileType.caption,
    toolbar: {
        borderTopWidth: StyleSheet.hairlineWidth,
    },
    toolbarRow: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: mobileSpace.xs,
        height: mobileControl.row,
        paddingHorizontal: mobileSpace.sm,
    },
    webview: { flex: 1 },
});
/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
