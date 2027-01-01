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
/** So that somebody who tries the demo sees that their pictures arrived. */
export const sawPictures = ({ images = [] }: Pick<TurnRequest, 'images'>): FakeStep[] =>
  images.length === 0 ? [] : [say(images.length === 1 ? 'I got your picture.' : `I got your ${images.length} pictures.`)];
