import type { FakeScript, FakeStep } from '../script.ts';
import { look, plan, sawPictures, say, think } from './pace.ts';
import { goalOf } from './plan.ts';

/** Without a team the prompt is what the owner wrote, with something before it at the start of a conversation. */
export const directMessage = (prompt: string): string => (prompt.split(/^The owner wrote[^\n]*:\n/m).at(-1) ?? '').trim();

const STEPS = ['Look at the project', 'Write down what you asked for', 'Tell you where it is'];

/** An agent that the owner works with alone: it changes the project's own folder and leaves the commit to the owner. */
export const directScript: FakeScript = {
  name: 'demo-direct',
  match: { role: 'direct' },
  steps: [
    say('I will look at the project first.'),
    plan(STEPS, 0),
    look('Read', 'README.md'),
    plan(STEPS, 1),
    think(1000),
    {
      type: 'next',
      steps: ({ request }): FakeStep[] => {
        const { slug, title, text } = goalOf(directMessage(request.prompt));
        const file = `notes/${slug}.md`;
        return [
          ...sawPictures(request),
          { type: 'write', path: file, content: `# ${title}\n\n${text}\n` },
          plan(STEPS, 2),
          say(`I wrote ${file} in the folder of the project. It is not committed yet: look at it, and tell me when I should commit it.`),
          plan(STEPS, 3),
        ];
      },
    },
  ],
};
