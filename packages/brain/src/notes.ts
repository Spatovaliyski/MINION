import type { Note } from '@orc/contracts';
import { queryTerms } from './search.ts';
import { compare, splitWords } from './text.ts';

export interface RankedNote {
  note: Note;
  /** 0 to 1. Pinned notes come first whatever their score. */
  score: number;
  /** Has a word of the text in it. The others are only here for their age or their pin. */
  fits: boolean;
}

const DAY = 24 * 60 * 60 * 1000;
/** After this time a note counts half as recent. */
const HALF_LIFE = 30 * DAY;
const RELEVANCE = 0.75;
/** What an outdated note keeps of its score. */
const OUTDATED = 0.5;
/** A longer term also fits the start of a word. A short one would fit too many. */
const PREFIX_FROM = 4;

/**
 * Pinned first, then by how well the words fit and how recent the note is. A rare word counts
 * more than one that is in most notes. Proposals that wait for the owner's approval, and retired notes, are left
 * out here as well, so a mistake in a query can't give them to an agent.
 */
export function rankNotes(notes: readonly Note[], context: { text: string; now: number; limit?: number }): RankedNote[] {
  const terms = new Set(queryTerms(context.text));
  const longest = [...terms].reduce((most, term) => Math.max(most, term.length), 0);
  const usable = notes.filter(note => note.approved && note.retiredAt === null);
  // Each word is looked up among the terms, so a long text costs no more than a short one.
  const found = usable.map(note => {
    const fits = new Set<string>();
    for (const word of splitWords(note.text.slice(0, 4000)).map(part => part.toLowerCase())) {
      if (terms.has(word)) fits.add(word);
      for (let end = PREFIX_FROM; end < word.length && end <= longest; end++) {
        const start = word.slice(0, end);
        if (terms.has(start)) fits.add(start);
      }
    }
    return fits;
  });
  const uses = new Map<string, number>();
  for (const fits of found) for (const term of fits) uses.set(term, (uses.get(term) ?? 0) + 1);
  const raw = found.map(fits => [...fits].reduce((sum, term) => sum + Math.log(1 + usable.length / uses.get(term)!), 0));
  // Compared with the best note and not with the whole task text, which has many words no note has.
  const best = raw.reduce((most, value) => Math.max(most, value), 0);
  return usable
    .map((note, i) => {
      const age = Math.max(0, context.now - note.updatedAt);
      const relevance = best === 0 ? 0 : raw[i]! / best;
      const score = RELEVANCE * relevance + (1 - RELEVANCE) * 0.5 ** (age / HALF_LIFE);
      return { note, score: note.isOutdated ? score * OUTDATED : score, fits: raw[i]! > 0 };
    })
    .sort((a, b) => Number(b.note.pinned) - Number(a.note.pinned) || b.score - a.score || b.note.updatedAt - a.note.updatedAt || compare(a.note.id, b.note.id))
    .slice(0, context.limit ?? Infinity);
}
