import { useQuery } from '@tanstack/react-query';

import { useMobileClient } from '../../connection/mobile-client-provider';

export const useRecentChattedSessions = () => {
    const { connectionScopeKey, isForeground, request, status } = useMobileClient();
    const isConnected = connectionScopeKey !== null && status === 'connected';
    const query = useQuery({
        enabled: isConnected && isForeground,
        gcTime: 60_000,
        networkMode: 'always',
        queryFn: () => request('mobile.session.recent', {}),
        queryKey: ['mobile', 'recent-chatted-sessions', connectionScopeKey ?? 'unpaired'],
        refetchOnMount: 'always',
        refetchOnReconnect: false,
        refetchOnWindowFocus: false,
        retry: false,
        staleTime: 0,
    });
    return { ...query, isConnected };
};
