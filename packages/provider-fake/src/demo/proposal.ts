import { LEAD_ROLE } from '@orc/contracts';
import type { FakeScript } from '../script.ts';
import { think } from './pace.ts';

interface Suggestion {
  library?: string;
  title?: string;
  access?: 'read' | 'write';
  instructions?: string;
  why: string;
  added?: string;
}

const has = (prompt: string, ...words: string[]): boolean => {
  const facts = /^> Has: (.*)$/m.exec(prompt)?.[1]?.split(', ') ?? [];
  return words.some(word => facts.includes(word));
};

/** Reads the same lines as a real agent would, and shows each kind of role once: as it is, with an addition, and made up. */
const suggest = (prompt: string): Suggestion[] => {
  const name = /^> Name: (.*)$/m.exec(prompt)?.[1] ?? 'this project';
  const size = /^> Size: (\w+)/m.exec(prompt)?.[1] ?? 'small';
  const isLarge = size === 'medium' || size === 'large';
  return [
    { library: LEAD_ROLE, why: `Somebody has to plan the work on ${name} and talk to you.` },
    { library: 'designer', why: 'People will see the result, so its look and words are decided first.' },
    {
      library: 'developer',
      why: size === 'empty' ? 'There is no code yet, so one person builds the first version.' : `The project is ${size}, so ${isLarge ? 'building it is steady work' : 'one developer is enough'}.`,
      added: has(prompt, 'tests') ? 'This project has tests already. Run them before you finish.' : 'This project has no tests yet. Start with one for each thing you change.',
    },
    ...(isLarge ? [{ library: 'tester', why: 'There is enough here that a change can break something else.' }] : []),
    ...(has(prompt, 'payments', 'accounts') ? [{ library: 'security-auditor', why: 'It deals with logins or money.' }] : []),
    {
      title: 'Opening Hours Keeper',
      access: 'write',
      instructions: 'You keep times, dates and time zones right everywhere in the project, and write a test for each special day.',
      why: 'A made-up role, to show how the demo marks one that is not in the library.',
    },
  ];
};

export const proposalScript: FakeScript = {
  name: 'demo-proposal',
  match: { instructions: 'You propose a team of AI agents' },
  steps: [
    think(3000),
    { type: 'quota', windows: [{ label: '5h', minutes: 300, usedPct: 43, resetsInMs: 3 * 3600_000 }] },
    { type: 'next', steps: ({ request }) => [{ type: 'done', text: JSON.stringify({ roles: suggest(request.prompt) }) }] },
  ],
};
