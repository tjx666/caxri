import { useEffect, useRef, useState } from 'react';

import { useMutation } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { useTranslation } from '../../../../i18n';
import { isQueryMethod, queryClient } from '../../../../queries/client';
import { steerDelegatedTask } from '../../../delegation/control/delegation-control-commands';

/**
 * Compact inline input inside the child Chat origin strip that steers a running delegated turn without taking the
 * Session over. Keeps the user's draft intact when delivery is refused so nothing is lost if the turn ended first.
 */
export function AgentChatDelegationSteerRow({
    delegationId,
    onClose,
}: {
    delegationId: string;
    onClose: () => void;
}) {
    const { t } = useTranslation();
    const inputReference = useRef<HTMLInputElement>(null);
    const [text, setText] = useState('');

    useEffect(() => {
        inputReference.current?.focus();
    }, []);

    const { isPending, mutate } = useMutation({
        mutationFn: (trimmed: string) => steerDelegatedTask(delegationId, trimmed),
        onSuccess: (outcome) => {
            if (outcome !== 'delivered') {
                return;
            }

            setText('');
            onClose();
        },
        onSettled: async () => {
            await queryClient.invalidateQueries({
                predicate: (query) => isQueryMethod(query.queryKey, 'agent.delegation.sessions'),
            });
        },
    });

    const submit = () => {
        const trimmed = text.trim();
        if (!trimmed || isPending) return;
        mutate(trimmed);
    };

    return (
        <form
            className="mt-1 flex min-w-0 items-center gap-1.5 pl-5"
            data-agent-chat-delegation-steer-form=""
            onSubmit={(event) => {
                event.preventDefault();
                submit();
            }}
        >
            <Input
                ref={inputReference}
                appearance="workbench"
                aria-label={t('delegation.origin.steerPlaceholder')}
                className="flex-1"
                disabled={isPending}
                placeholder={t('delegation.origin.steerPlaceholder')}
                size="compact"
                type="text"
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key !== 'Escape') {
                        return;
                    }

                    event.preventDefault();
                    onClose();
                }}
            />
            <Button disabled={isPending || text.trim().length === 0} size="sm" type="submit">
                {t('delegation.origin.steerSend')}
            </Button>
            <Button disabled={isPending} size="sm" type="button" variant="ghost" onClick={onClose}>
                {t('common.cancel')}
            </Button>
        </form>
    );
}
