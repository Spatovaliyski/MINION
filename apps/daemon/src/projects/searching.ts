import { MAX_FOUND_LINES, MAX_FOUND_LINES_PER_FILE, MAX_SHOWN_FILE_CHARS, OrcError, type FoundInFiles, type Ms, type Sha } from '@orc/contracts';
import type { CommittedFiles } from '@orc/git';
import { looksSecret } from '../brain/secrets.ts';
import { redact } from '../redact.ts';

/** Git looks at as many to tell text from other data. */
export const BINARY_BYTES = 8_000;
/** What the page would cut can't be opened at the line that was found. */
const MAX_BYTES = MAX_SHOWN_FILE_CHARS;
/** Read at once. Between two lots the daemon does its other work. */
const LOT_FILES = 64;
const LOT_BYTES = 1_000_000;
/** What is shown of a line beside the hit. */
const BEFORE_CHARS = 60;
const AFTER_CHARS = 200;
/** Of all devices and pages. Past that the oldest one ends. */
const MAX_AT_ONCE = 4;

export interface SearchLimits {
  lines: number;
  linesPerFile: number;
  /** Once the files are listed. */
  ms: Ms;
}
const LIMITS: SearchLimits = { lines: MAX_FOUND_LINES, linesPerFile: MAX_FOUND_LINES_PER_FILE, ms: 10_000 };

type FoundFile = FoundInFiles['files'][number];

const expired = () => new OrcError('expired', 'Another search took the place of this one');

/** Exactly these letters. Every character that means something in a pattern stands for itself. */
const patternOf = (text: string, matchCase: boolean): RegExp => new RegExp(text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'), matchCase ? 'u' : 'iu');

/** Without half of a character at either end. */
const whole = (text: string): string => text.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');

const foundIn = (path: string, bytes: Uint8Array, pattern: RegExp, room: number): FoundFile | null => {
  if (bytes.subarray(0, BINARY_BYTES).includes(0)) return null;
  const text = new TextDecoder().decode(bytes);
  if (!pattern.test(text)) return null;
  const lines: FoundFile['lines'] = [];
  let more = 0;
  // As the page shows it: a secret is not found, and its lines don't count.
  for (const [index, line] of redact(text).split(/\r\n?|\n/).entries()) {
    const hit = pattern.exec(line);
    if (!hit) continue;
    if (lines.length >= room) {
      more++;
      continue;
    }
    const end = hit.index + hit[0].length;
    const isCut = hit.index > BEFORE_CHARS;
    const before = isCut ? `…${whole(line.slice(hit.index - BEFORE_CHARS, hit.index))}` : line.slice(0, hit.index).trimStart();
    lines.push({ line: index + 1, before, match: hit[0], after: `${whole(line.slice(end, end + AFTER_CHARS))}${line.length > end + AFTER_CHARS ? '…' : ''}` });
  }
  return lines.length > 0 ? { path, lines, more } : null;
};

/**
 * Looks for a text in all files of a commit or tree. Reads what Git has recorded, so no link is followed and nothing that is ignored
 * gets in, and no program is ever given the text.
 */
export const createFileSearch = (committed: Pick<CommittedFiles, 'list' | 'open'>, limits: SearchLimits = LIMITS) => {
  /** By who reads. The oldest is first. */
  const running = new Map<string, AbortController>();

  const look = async (repo: string, sha: Sha, { text, matchCase }: { text: string; matchCase: boolean }, ended: AbortSignal): Promise<FoundInFiles> => {
    const needCurrent = () => {
      if (ended.aborted) throw expired();
    };
    needCurrent();
    const pattern = patternOf(text, matchCase);
    const listed = (await committed.list(repo, sha)).filter(({ path }) => !looksSecret(path));
    needCurrent();
    const files = listed.filter(({ size }) => size !== null && size <= MAX_BYTES);
    const found: FoundInFiles = { files: [], cut: null, large: listed.length - files.length };
    let left = limits.lines;

    const late = AbortSignal.timeout(limits.ms);
    const stop = AbortSignal.any([ended, late]);
    const stopped = new Promise<null>(resolve => stop.addEventListener('abort', () => resolve(null), { once: true }));
    const reader = await committed.open(repo);
    try {
      for (let at = 0; at < files.length; ) {
        const lot = [];
        for (let bytes = 0; at < files.length && lot.length < LOT_FILES && bytes < LOT_BYTES; at++) {
          lot.push(files[at]!);
          bytes += files[at]!.size!;
        }
        const contents = stop.aborted ? null : await Promise.race([Promise.all(lot.map(({ blob }) => reader.read(blob, MAX_BYTES))), stopped]);
        needCurrent();
        if (contents === null) return { ...found, cut: 'time' };
        for (const [index, { path }] of lot.entries()) {
          const bytes = contents[index];
          const file = bytes ? foundIn(path, bytes, pattern, Math.min(limits.linesPerFile, left)) : null;
          if (!file) continue;
          found.files.push(file);
          left -= file.lines.length;
          if (left === 0) return { ...found, cut: 'number' };
        }
      }
      return found;
    } finally {
      // Nobody waits for the program to end.
      void reader.close().catch(() => {});
    }
  };

  /** Ends the search that the same `reader` has begun before. `where`: which files, once they are known. */
  return async (reader: string, wanted: { text: string; matchCase: boolean }, where: () => Promise<{ repo: string; sha: Sha }>): Promise<FoundInFiles> => {
    running.get(reader)?.abort();
    running.delete(reader);
    for (const [oldest, control] of running) {
      if (running.size < MAX_AT_ONCE) break;
      control.abort();
      running.delete(oldest);
    }
    const control = new AbortController();
    running.set(reader, control);
    try {
      const { repo, sha } = await where();
      return await look(repo, sha, wanted, control.signal);
    } finally {
      if (running.get(reader) === control) running.delete(reader);
    }
  };
};
