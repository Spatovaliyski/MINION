import type { FakeScript, FakeStep } from '../script.ts';
import { unfinished } from './manager.ts';
import { say, think } from './pace.ts';
import { readDiff } from './results.ts';

/** Of the daemon: the first line of what it is asked. */
const ASKED = /^Judge the change of task ([\w-]+), commit/m;

const verdict = (said: 'good' | 'fix' | 'unsure', reason: string): FakeStep => ({ type: 'mcp', tool: 'give_verdict', input: { verdict: said, reason } });

/** Reads one finished change, and knows nothing else. */
export const reviewerScript: FakeScript = {
  name: 'demo-reviewer',
  match: { role: 'reviewer' },
  steps: [
    {
      type: 'next',
      steps: ({ request }) => {
        const taskId = ASKED.exec(request.prompt)?.[1];
        return taskId === undefined ? [verdict('unsure', 'I was not told which task to look at.')] : [{ type: 'mcp', tool: 'get_diff', input: { taskId }, saveAs: 'diff' }];
      },
    },
    think(1500),
    {
      type: 'next',
      steps: ({ saved }) => {
        const { headSha, patch, files } = readDiff(saved.get('diff'));
        if (headSha === null) return [verdict('unsure', 'I could not read the change.')];
        const missing = unfinished(patch);
        if (missing !== null) return [say('This is not finished yet.'), verdict('fix', `Not finished yet: ${missing}. Do it and remove the TODO. The rest is fine.`)];
        return [say(`I read ${files.length > 0 ? files.join(', ') : 'the change'}. It does what the task asks for.`), verdict('good', 'Read the whole change. It meets the acceptance criteria.')];
      },
    },
  ],
};
