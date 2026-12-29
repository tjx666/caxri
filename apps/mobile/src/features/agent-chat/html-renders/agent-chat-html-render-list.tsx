/* eslint-disable no-use-before-define, @typescript-eslint/no-use-before-define -- React Native styles stay after the component they describe. */
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import type { AgentChatHtmlRenderReference } from '@caxri/protocol';
import { LayoutTemplate, Maximize2 } from 'lucide-react-native';

import { Card } from '../../../components/card';
import { useTranslation } from '../../../i18n';
import { mobileType } from '../../../theme/scale';
import type { MobileTheme } from '../../../theme/tokens';
import { useMobileClient } from '../../connection/mobile-client-provider';
import { AgentChatResultRow } from '../agent-chat-result-row';
import { htmlRenderCacheKey, mobileHtmlRenderCache } from './agent-chat-html-render-loader';
import { AgentChatHtmlRenderModal } from './agent-chat-html-render-modal';
import { htmlRenderListSubtitleKey } from './agent-chat-html-render-state';

/**
 * Lightweight tap-to-open HTML card rows rendered inside the scrolling timeline with zero inline WebViews. Selecting a
 * card opens a single fullscreen modal viewer.
 */
export const AgentChatHtmlRenderList = ({
    htmlRenders,
    terminalId,
    theme,
}: {
    htmlRenders: readonly AgentChatHtmlRenderReference[] | undefined;
    terminalId: string | undefined;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const { connectionScopeKey, status } = useMobileClient();
    const isConnected = status === 'connected';
    const [selected, setSelected] = useState<AgentChatHtmlRenderReference | null>(null);
    if (!htmlRenders || htmlRenders.length === 0) return null;
    return (
        <>
            {htmlRenders.map((render) => {
                const cacheKey = htmlRenderCacheKey(
                    connectionScopeKey,
                    terminalId,
                    render.renderId,
                );
                const isCached = cacheKey !== null && mobileHtmlRenderCache.has(cacheKey);
                return (
                    <Card key={render.renderId} padded={false} theme={theme}>
                        <AgentChatResultRow
                            accessibilityLabel={t('chat.htmlRender.openCard', {
                                title: render.title,
                            })}
                            accessibilityRole="button"
                            onPress={() => setSelected(render)}
                            testID={`agent-chat-html-render-${render.renderId}`}
                            theme={theme}
                            tile={<LayoutTemplate color={theme.text} size={16} />}
                            trailing={<Maximize2 color={theme.muted} size={16} />}
                        >
                            <Text numberOfLines={2} style={[styles.title, { color: theme.text }]}>
                                {render.title}
                            </Text>
                            <Text
                                numberOfLines={1}
                                style={[styles.subtitle, { color: theme.muted }]}
                            >
                                {t(htmlRenderListSubtitleKey({ isCached, isConnected }))}
                            </Text>
                        </AgentChatResultRow>
                    </Card>
                );
            })}
            <AgentChatHtmlRenderModal
                onClose={() => setSelected(null)}
                render={selected}
                terminalId={terminalId}
                theme={theme}
            />
        </>
    );
};

const styles = StyleSheet.create({
    title: mobileType.body,
    subtitle: mobileType.caption,
});
/* eslint-enable no-use-before-define, @typescript-eslint/no-use-before-define */
