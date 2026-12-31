import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { antigravityUserInputText } from '../conversation/user-input';
import { readAntigravityVisibleMessages } from '../conversation/visible-messages';
import { readAntigravityConversation } from '../conversation-database';
import { decodeWireFields } from '../protobuf-wire';
import { writeAntigravityConversation } from './fixtures/conversation-database';
import { encodeMessage } from './fixtures/protobuf-encode';

const ID = '4c4f7b1a-7563-4119-bf5d-6969b2323e4b';

function encodeSkillScopeItem(skillName: string): Uint8Array {
    return encodeMessage([
        [
            2,
            [
                [
                    27,
                    [
                        [
                            1,
                            [
                                [1, skillName],
                                [2, `<SKILL>Use ${skillName}</SKILL>`],
                            ],
                        ],
                    ],
                ],
            ],
        ],
    ]);
}

describe('Antigravity USER_INPUT decoding', () => {
    let home: string;

    beforeEach(async () => {
        home = await mkdtemp(join(tmpdir(), 'caxri-antigravity-user-input-'));
    });

    afterEach(async () => {
        await rm(home, { force: true, recursive: true });
    });

    it('reads userResponse (field 2) and falls back to items text and skill scope names', () => {
        const withUserResponse = decodeWireFields(
            encodeMessage([
                [2, '/session-retro agy sessions'],
                [3, encodeSkillScopeItem('session-retro')],
                [3, [[1, ' agy sessions']]],
            ]),
        );
        expect(antigravityUserInputText(withUserResponse)).toBe('/session-retro agy sessions');

        const bareCommand = decodeWireFields(
            encodeMessage([
                [2, '/daily-report'],
                [3, encodeSkillScopeItem('daily-report')],
                [3, [[1, '']]],
            ]),
        );
        expect(antigravityUserInputText(bareCommand)).toBe('/daily-report');

        const skillOnly = decodeWireFields(
            encodeMessage([
                [3, encodeSkillScopeItem('audit-architecture-debt')],
                [3, [[1, '']]],
            ]),
        );
        expect(antigravityUserInputText(skillOnly)).toBe('/audit-architecture-debt');
    });

    it('surfaces slash-command and skill-only turns in both conversation and visible-message readers', async () => {
        const path = await writeAntigravityConversation(home, {
            id: ID,
            cwd: '/workspace/demo',
            turns: [
                { prompt: '', reply: '先生成日报汇总。', at: 1_790_000_000 },
                { prompt: '', reply: '开始检查架构债。', at: 1_790_000_020 },
            ],
        });
        const database = new Database(path);
        const step0Payload = encodeMessage([
            [1, 14],
            [
                19,
                [
                    [2, '/daily-report'],
                    [3, encodeSkillScopeItem('daily-report')],
                    [3, [[1, '']]],
                ],
            ],
        ]);
        const step2Payload = encodeMessage([
            [1, 14],
            [
                19,
                [
                    [3, encodeSkillScopeItem('audit-architecture-debt')],
                    [3, [[1, '']]],
                ],
            ],
        ]);
        database.prepare('UPDATE steps SET step_payload = ? WHERE idx = 0').run(step0Payload);
        database.prepare('UPDATE steps SET step_payload = ? WHERE idx = 2').run(step2Payload);
        database.close();

        expect(readAntigravityConversation(path)?.messages).toEqual([
            { role: 'user', text: '/daily-report' },
            { role: 'assistant', text: '先生成日报汇总。' },
            { role: 'user', text: '/audit-architecture-debt' },
            { role: 'assistant', text: '开始检查架构债。' },
        ]);
        expect(
            readAntigravityVisibleMessages(path, {
                maxMessages: 10,
                maxRetainedChars: 10_000,
            })?.messages,
        ).toEqual([
            { role: 'user', text: '/daily-report' },
            { role: 'assistant', text: '先生成日报汇总。' },
            { role: 'user', text: '/audit-architecture-debt' },
            { role: 'assistant', text: '开始检查架构债。' },
        ]);
    });
});
