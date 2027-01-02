import type { TurnRequest } from '@orc/contracts';
import type { FakeStep } from '../script.ts';

/** How the demo agents talk and move: seconds, so that a person can follow. `delayScale` makes them faster. */
export const say = (text: string): FakeStep => ({ type: 'text', text, chunkSize: 12, chunkDelayMs: 60 });
export const look = (name: string, summary: string): FakeStep => ({ type: 'tool', name, summary, ms: 500 });
/** Reads the instructions of a skill, as a real agent does before it works by them. */
export const learn = (skill: string): FakeStep => ({ type: 'tool', name: 'Read', summary: `.claude/skills/${skill}/SKILL.md`, ms: 500, skills: [skill] });
/** Its to-do list while it is at the step `at`, counted from 0. With `at` at the end everything is done. */
export const plan = (steps: readonly string[], at: number): FakeStep => ({
  type: 'todo',
  steps: steps.map((text, i) => ({ text, state: i < at ? 'done' : i === at ? 'doing' : 'open' })),
});
export const think = (ms: number): FakeStep => ({ type: 'think', ms });

/** What came back of a look at a video. */
const toldOf = (answer: unknown): string => {
  if (typeof answer !== 'object' || answer === null) return `I could not look closer at your video: ${String(answer)}`;
  const { length, sheets = [], note } = answer as { length?: string; sheets?: string[][]; note?: string };
  return `I looked closer at your video, which is ${length} long. I see something new at ${sheets.flat().join(', ')}.${note ? ` ${note}` : ''}`;
};

/** So that somebody who tries the demo sees that their pictures arrived, and what an agent can see of a video. "from 3:35 to 3:50" in their message looks there. */
export const sawPictures = ({ images = [], prompt }: Pick<TurnRequest, 'images' | 'prompt'>): FakeStep[] => {
  if (images.length === 0) return [];
  const video = /see_video with the video (\S+) shows/.exec(prompt)?.[1];
  if (video === undefined) return [say(images.length === 1 ? 'I got your picture.' : `I got your ${images.length} pictures.`)];
  const [, from, to] = /\bfrom (\d+:\d\d(?:\.\d+)?) to (\d+:\d\d(?:\.\d+)?)/.exec(prompt) ?? [];
  return [
    say('I got your video. I look at it more closely.'),
    { type: 'mcp', tool: 'see_video', input: { video, ...(from && { from, to }) }, saveAs: 'video' },
    { type: 'next', steps: ({ saved }): FakeStep[] => [say(toldOf(saved.get('video')))] },
  ];
};

/** A command with what it prints, which the page can open. Nothing is run. */
export const run = (command: string, prints: readonly string[], ms = 2500): FakeStep => ({ type: 'tool', name: 'Bash', summary: command, ms, prints });

/** The time it takes to make the text of a file, before it is written. */
export const compose = (file: string, ms = 2500): FakeStep[] => [{ type: 'activity', activity: { kind: 'writing', file } }, { type: 'delay', ms }];
