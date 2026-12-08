import type { SessionRelation } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import {
    creatorSessionPreface,
    DELEGATION_SUMMARY_INSTRUCTION,
    delegationTaskBody,
    RETRY_PREFACE,
    RETRY_RESUME_PREFACE,
} from '../task-body';

const database = (relation?: SessionRelation) =>
    ({
        getSession: () => ({ createdByRelation: relation }),
    }) as unknown as Parameters<typeof delegationTaskBody>[0];
const record = (frozenInstructions?: string) => ({
    frozenInstructions,
    input: {
        projectId: 'project',
        sessionId: 'session',
        provider: 'claude' as const,
        prompt: 'Check the retry design.',
    },
});

describe('delegationTaskBody', () => {
    it.each(['delegated', 'consult'] as const)(
        'asks a task of a %s Session for the closing Summary line, after instructions and prompt',
        (relation) => {
            expect(delegationTaskBody(database(relation), record('Be brief.'))).toBe(
                `Be brief.\n\nCheck the retry design.\n\n${DELEGATION_SUMMARY_INSTRUCTION}`,
            );
            expect(delegationTaskBody(database(relation), record())).toBe(
                `Check the retry design.\n\n${DELEGATION_SUMMARY_INSTRUCTION}`,
            );
        },
    );

    it.each([undefined, 'handoff' as const])(
        'leaves the body as it was in a Session whose result is never stored (%s)',
        (relation) => {
            expect(delegationTaskBody(database(relation), record('Be brief.'))).toBe(
                'Be brief.\n\nCheck the retry design.',
            );
        },
    );

    it('leaves the body alone when the Session is gone', () => {
        const missing = { getSession: () => {} } as unknown as Parameters<
            typeof delegationTaskBody
        >[0];

        expect(delegationTaskBody(missing, record())).toBe('Check the retry design.');
    });

    it('words the instruction as one line with the label the summary reader looks for', () => {
        expect(DELEGATION_SUMMARY_INSTRUCTION).toBe(
            'When you finish, end your final answer with one line: `Summary: <one sentence, at most 200 characters, on what you did or found>`.',
        );
        expect(DELEGATION_SUMMARY_INSTRUCTION).not.toContain('\n');
    });

    it('opens a retry started over with the fresh preface and a resumed retry with the resume preface', () => {
        expect(
            delegationTaskBody(database(), { ...record(), receipt: { retryOf: 'failed' } }),
        ).toBe(`${RETRY_PREFACE}\n\nCheck the retry design.`);
        expect(
            delegationTaskBody(database(), {
                ...record('Be brief.'),
                receipt: { retryOf: 'failed', resumeFrom: 'failed' },
            }),
        ).toBe(`${RETRY_RESUME_PREFACE}\n\nBe brief.\n\nCheck the retry design.`);
    });

    describe('creator preface', () => {
        const withCreator = (relation: SessionRelation | undefined, creatorTitle?: string) =>
            ({
                getSession: (id: string) =>
                    id === 'creator'
                        ? { id: 'creator', title: creatorTitle }
                        : { id, createdBySessionId: 'creator', createdByRelation: relation },
            }) as unknown as Parameters<typeof delegationTaskBody>[0];

        it.each(['delegated', 'handoff', 'independent'] as const)(
            'opens a task of a %s Session with the creator and the command that reads it',
            (relation) => {
                const body = delegationTaskBody(withCreator(relation, 'Login page'), record());

                expect(body.split('\n\n', 1)[0]).toBe(
                    creatorSessionPreface('Login page', 'creator'),
                );
                expect(body.split('\n\n', 1)[0]).toBe(
                    'This task was started from Session "Login page" (id: creator). If the task is unclear, read the discussion there first: `caxri agent session transcript creator`.',
                );
            },
        );

        it('names "another Session" when the creator has no title', () => {
            expect(delegationTaskBody(withCreator('independent'), record())).toContain(
                'started from another Session (id: creator)',
            );
        });

        it('leaves a consult and a relation-less (Caxri Bot) Session without it', () => {
            expect(delegationTaskBody(withCreator('consult'), record())).not.toContain(
                'agent session transcript',
            );
            expect(delegationTaskBody(withCreator(undefined), record())).toBe(
                'Check the retry design.',
            );
        });

        it('goes after a retry preface and before the frozen instructions', () => {
            expect(
                delegationTaskBody(withCreator('handoff', 'T'), {
                    ...record('Be brief.'),
                    receipt: { retryOf: 'failed' },
                }),
            ).toBe(
                `${RETRY_PREFACE}\n\n${creatorSessionPreface('T', 'creator')}\n\nBe brief.\n\nCheck the retry design.`,
            );
        });
    });

    it('adds no preface to a task that is not a retry', () => {
        expect(
            delegationTaskBody(database(), { ...record(), receipt: { resumeFrom: 'earlier' } }),
        ).toBe('Check the retry design.');
    });
});
