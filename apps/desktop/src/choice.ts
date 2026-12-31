import { readFileSync, writeFileSync } from 'node:fs';
import { parseAddress } from './address.ts';

/** Which MINION the window shows: one that runs here, or one on another computer. */
export type Choice = { mode: 'local' } | { mode: 'remote'; origin: string };

/** Null before the first choice, and for a file that can't be trusted: then the owner chooses again. */
export const readChoice = (file: string): Choice | null => {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as { mode?: unknown; origin?: unknown };
    if (value.mode === 'local') return { mode: 'local' };
    if (value.mode !== 'remote' || typeof value.origin !== 'string') return null;
    const address = parseAddress(value.origin);
    return address && { mode: 'remote', origin: address.origin };
  } catch {
    return null;
  }
};

export const writeChoice = (file: string, choice: Choice): void => writeFileSync(file, JSON.stringify(choice));
