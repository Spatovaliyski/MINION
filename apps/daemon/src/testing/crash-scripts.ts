import type { FakeScript } from '@orc/provider-fake';
import { manager, say, submit, worker, write } from './team-bench.ts';

/** Shared by the crash test and by the daemon that it lets crash. The Manager plans one task, unless it exists. */
export const crashScripts: FakeScript[] = [
  manager(
    { type: 'mcp', tool: 'get_board', input: {}, saveAs: 'board', required: true },
    {
      type: 'next',
      steps: ({ saved }) =>
        (saved.get('board') as { tasks: unknown[] }).tasks.length > 0
          ? [say('The task is there')]
          : [{ type: 'mcp', tool: 'create_task', input: { title: 'One file', brief: 'Write a.txt', acceptance: 'It exists', role: 'backend' }, required: true }],
    },
  ),
  worker({ type: 'mcp', tool: 'save_note', input: { text: 'The file is called a.txt' } }, write('a.txt', 'Once\n'), submit()),
];
