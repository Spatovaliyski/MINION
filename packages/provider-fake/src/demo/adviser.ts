import type { FakeScript, FakeStep } from '../script.ts';
import { look, sawPictures, say, think } from './pace.ts';
import { ownerMessage } from './plan.ts';
import { readBoard, type Board } from './results.ts';

const answer = (message: string | null, { tasks }: Board): string => {
  const open = tasks.filter(({ state }) => !['merged', 'accepted', 'closed', 'cancelled'].includes(state));
  const work =
    tasks.length === 0 ? 'Nothing is planned yet.'
    : open.length === 0 ? `All ${tasks.length} tasks are finished.`
    : `${open.length} of ${tasks.length} tasks are open: ${open.map(({ title }) => title).join('; ')}.`;
  const heard = message === null ? 'Nobody asked me anything new.' : `You asked: ${message.split('\n', 1)[0]}`;
  return `${heard}\n\n${work} I only read and answer here. If something should change, give it to the Manager as a goal.`;
};

/** A role that the owner talks to without a task: it looks around, answers, and changes nothing. */
export const adviserScript: FakeScript = {
  name: 'demo-adviser',
  match: { role: 'adviser' },
  steps: [
    think(1000),
    look('Read', 'README.md'),
    { type: 'mcp', tool: 'get_board', input: {}, saveAs: 'board' },
    { type: 'next', steps: ({ request, saved }): FakeStep[] => [...sawPictures(request), say(answer(ownerMessage(request.prompt), readBoard(saved.get('board'))))] },
  ],
};
