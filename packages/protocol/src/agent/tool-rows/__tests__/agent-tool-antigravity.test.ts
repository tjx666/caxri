import { describe, expect, it } from 'vitest';

import { describeAgentTool } from '../../agent-tool-presentation';

describe('Antigravity tool presentation', () => {
    it('presents media, schedule, and swarm tools with dedicated labels', () => {
        expect(describeAgentTool({ name: 'imageGeneration' })).toMatchObject({
            kind: 'image',
            label: 'Generated image',
        });
        expect(describeAgentTool({ name: 'schedule' })).toMatchObject({
            label: 'Scheduled',
        });
        expect(describeAgentTool({ name: 'swarm' })).toMatchObject({
            label: 'Managed swarm',
        });
        expect(describeAgentTool({ name: 'swarmMessage' })).toMatchObject({
            label: 'Messaged swarm',
        });
        expect(describeAgentTool({ name: 'swarmBoard' })).toMatchObject({
            kind: 'read',
            label: 'Read swarm board',
        });
        expect(describeAgentTool({ name: 'swarmWait' })).toMatchObject({
            kind: 'wait',
            label: 'Waited for swarm',
        });
    });

    it('hides UUID agent recipients from sendMessage summaries', () => {
        expect(
            describeAgentTool({
                name: 'sendMessage',
                summary: 'to 11111111-2222-3333-4444-555555555555: Check status',
            }),
        ).toMatchObject({
            subject: 'Check status',
        });
    });
});
