import { KeyRound } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';

import { useTranslation } from '../../../i18n';
import { useWorkbenchStore } from '../../../stores/workbench';
import { openSession } from '../../session/session-commands';
import { StatusItem } from '../status-item';
import { onePasswordRequestChipCopy } from './one-password-request-label';

/**
 * Which Session's Agent is running a 1Password CLI command right now, so the user can tell who triggered 1Password's
 * authorization prompt and why before answering it (issue #4236). It shows only while the command runs and keeps the
 * clickable item's default foreground: a request waiting on the user is not a degradation. A click opens that Session.
 */
export function OnePasswordRequestChip() {
    const { t } = useTranslation();
    const terminals = useWorkbenchStore(
        useShallow((state) =>
            (state.bootstrap?.terminals ?? []).filter((terminal) => terminal.onePasswordCommand),
        ),
    );
    const sessions = useWorkbenchStore((state) => state.bootstrap?.sessions);
    const copy = onePasswordRequestChipCopy(terminals, sessions ?? [], t);
    if (!copy) return null;
    return (
        <StatusItem
            icon={<KeyRound />}
            ariaLabel={copy.description}
            title={copy.description}
            className="statusbar-one-password"
            onClick={() => openSession(copy.sessionId)}
        >
            {copy.text}
        </StatusItem>
    );
}
