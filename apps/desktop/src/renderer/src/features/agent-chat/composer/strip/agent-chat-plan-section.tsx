import { useRef } from 'react';

import { ListTodo } from 'lucide-react';

import { useScrollEdge } from '../../../../hooks/use-scroll-edge';
import { useTranslation } from '../../../../i18n';
import { AgentChatPlanSteps } from '../../tools/agent-chat-plan-steps';
import { AgentChatStripSection } from './agent-chat-strip-section';
import type { AgentChatPlanSection as AgentChatPlanSectionView } from './agent-chat-strip-sections';
import { agentChatPlanProgressLabel } from './agent-chat-strip-sections';

/**
 * The Agent's latest plan as a collapsible list in the composer strip (`agentChatPlanSection`): the header counts the
 * steps done, and once folded also names the step the Agent is on, so a long plan can stay one row without hiding where
 * the turn is.
 */
export function AgentChatPlanSection({
    isTurnRunning,
    section,
    terminalId,
}: {
    isTurnRunning: boolean;
    section: AgentChatPlanSectionView;
    terminalId: string;
}) {
    const { t } = useTranslation();
    const scrollReference = useRef<HTMLDivElement>(null);
    useScrollEdge(scrollReference);
    const { plan, progress } = section;
    return (
        <AgentChatStripSection
            ariaLabel={agentChatPlanProgressLabel(progress, t)}
            glyph={<ListTodo aria-hidden="true" className="size-3.5 shrink-0" />}
            label={t('agentChat.plan.label')}
            meta={`${progress.completed}/${progress.total}`}
            section="plan"
            summary={progress.current}
            terminalId={terminalId}
        >
            <div className="scroll-edge-shell relative">
                <div
                    className="max-h-48 overflow-y-auto overscroll-contain px-2 text-[12px] leading-5"
                    ref={scrollReference}
                >
                    <AgentChatPlanSteps isTurnRunning={isTurnRunning} plan={plan} />
                </div>
            </div>
        </AgentChatStripSection>
    );
}
