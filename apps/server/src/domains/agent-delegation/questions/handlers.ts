import type { DomainHandlers } from '../../domain-services';
import type { DelegationQuestions } from './service';

export type QuestionMethod =
    | 'agent.delegation.askInternal'
    | 'agent.delegation.askWaitInternal'
    | 'agent.delegation.askCancelInternal'
    | 'agent.delegation.questionsInternal'
    | 'agent.delegation.answerInternal'
    | 'agent.delegation.questionAnswer'
    | 'agent.delegation.questionDetail';

/**
 * The handler map for the questions a delegated Agent asks the Agent that delegated it. The public methods are routed
 * by Server Core to their Internal twins, which carry the caller's authority. The two owner-only methods are enforced
 * from their method specs before they run and take no authority: the user is the owner.
 */
export function createQuestionHandlers(
    questions: DelegationQuestions,
): Pick<DomainHandlers, QuestionMethod> {
    return {
        'agent.delegation.askInternal': ({ text, options, requestId, ...authority }) =>
            questions.ask(authority, { text, options, requestId }),
        'agent.delegation.askWaitInternal': ({ questionId, timeoutMs, ...authority }, signal) =>
            questions.askWait(authority, { questionId, timeoutMs }, signal),
        'agent.delegation.askCancelInternal': ({ questionId, ...authority }) =>
            questions.askCancel(authority, questionId),
        'agent.delegation.questionsInternal': ({ delegationId, ...authority }) =>
            questions.list(authority, delegationId),
        'agent.delegation.answerInternal': ({ delegationId, questionId, text, ...authority }) =>
            questions.answer(authority, { delegationId, questionId, text }),
        'agent.delegation.questionAnswer': (input) => questions.answerAsUser(input),
        'agent.delegation.questionDetail': ({ delegationId }) => questions.detail(delegationId),
    };
}
