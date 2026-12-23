import crypto from 'node:crypto';
import process from 'node:process';

/**
 * Like `agy` 1.5 moving a slow foreground command to the background: the prompt ends while the command still runs, and
 * the command reports finished afterwards. A `daemon` command is started as one (`IsDaemon`), a `task` command moves
 * into `agy`'s background task manager without updating the tool call again, and a `forever` one never finishes.
 */
export function startAntigravityBackgroundCommand(
    text: string,
    emit: (payload: Record<string, unknown>) => void,
    sessionId?: string,
): void {
    const toolCallId = crypto.randomUUID();
    const isTask = text.includes('task');
    emit({
        sessionUpdate: 'tool_call',
        toolCallId,
        name: 'run_command',
        title: 'npm run build',
        kind: 'execute',
        status: 'in_progress',
        rawInput: {
            CommandLine: 'npm run build',
            Cwd: process.cwd(),
            IsDaemon: text.includes('daemon'),
        },
        ...(isTask && {
            content: [
                {
                    type: 'content',
                    content: {
                        type: 'text',
                        text: `Tool is running as a background task with task id: ${sessionId ?? 'fake'}/task-1`,
                    },
                },
            ],
        }),
    });
    if (isTask || text.includes('daemon') || text.includes('forever')) return;
    setTimeout(() => {
        emit({
            sessionUpdate: 'tool_call_update',
            toolCallId,
            status: 'completed',
            content: [{ type: 'content', content: { type: 'text', text: 'built' } }],
        });
    }, 300);
}
