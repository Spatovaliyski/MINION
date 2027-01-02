import { createHash } from 'node:crypto';
import { Collector } from './collector.ts';
import { cleanComment, firstComment } from './comments.ts';
import { decodeText } from './decode.ts';
import { isGeneratedPath, isGeneratedText, isMarkdown, isMinified, languageOf, manifestKind } from './languages.ts';
import { DEFAULT_LIMITS, type IndexLimits } from './limits.ts';
import { readLines } from './lines.ts';
import { readManifest } from './manifests.ts';
import { readMarkdown } from './markdown.ts';
import { createParserHost, type ParserHost } from './parser-host.ts';
import { isRulePath, isSkillPath, readSkill } from './skill-file.ts';
import { createSlicer, runSliced, type Slicer, type Steps } from './slices.ts';
import { baseOf, compare } from './text.ts';
import type { Outline } from './tree-sitter.ts';
import type { FileEntry, SkipReason } from './types.ts';
import { readUses } from './uses.ts';

/** Raise this when the same file would give another entry, so that stored entries are rebuilt. */
export const INDEX_VERSION = 4;

export interface TrackedFile {
  /** Relative to the repository root, with forward slashes, as Git prints it. */
  path: string;
  /**
   * Identifies the bytes that `read` returns, for example the blob id from `git ls-tree`. With it,
   * unchanged files aren't even read. Leave it out when reading a working copy.
   */
  hash?: string | null;
  size?: number | null;
}

/**
 * Returns at most `maxBytes` + 1 bytes, or null when the file can't be read. The one extra byte
 * shows that a file is too large. Must not follow links out of the repository.
 */
export type ReadFile = (path: string, maxBytes: number) => Promise<Uint8Array | null>;

export interface IndexOptions {
  files: readonly TrackedFile[];
  read: ReadFile;
  /** Entries of the last run. */
  previous?: Iterable<FileEntry>;
  limits?: Partial<IndexLimits>;
  signal?: AbortSignal;
  /** How long the event loop may be busy at a time. A single step can go a little over. */
  sliceMs?: number;
  onProgress?: (progress: { done: number; total: number }) => void;
}

export interface IndexResult {
  /** Sorted by path. */
  entries: FileEntry[];
  /** New or different entries: the rows to write. */
  changed: FileEntry[];
  /** Paths to delete from the search table. */
  removed: string[];
  stats: {
    files: number;
    reused: number;
    read: number;
    symbols: number;
    skipped: Partial<Record<SkipReason, number>>;
    /** Paths that were left out because they can't be repository paths. */
    refused: number;
    ms: number;
  };
  problems: string[];
}

/** Files that are read or parsed at the same time. */
const AHEAD = 12;

/**
 * Does not throw for a bad file, only when `signal` aborts. Holds the text of only a few files at
 * a time, however large the repository is.
 */
export async function indexFiles(options: IndexOptions): Promise<IndexResult> {
  const started = performance.now();
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  let done = 0;
  const total = options.files.length;
  const slicer = createSlicer(options.sliceMs, options.signal, () => options.onProgress?.({ done, total }));
  options.signal?.throwIfAborted();

  const previous = new Map<string, FileEntry>();
  const entries = new Map<string, FileEntry>();
  const todo: TrackedFile[] = [];
  let refused = 0;
  await runSliced(
    (function* (): Steps<void> {
      for (const entry of options.previous ?? []) {
        previous.set(entry.path, entry);
        yield;
      }
      const seen = new Set<string>();
      for (const file of options.files) {
        yield;
        if (!isRepositoryPath(file.path) || seen.has(file.path)) {
          refused++;
          done++;
          continue;
        }
        seen.add(file.path);
        const old = previous.get(file.path);
        const known = old?.version === INDEX_VERSION && old.skipped !== 'unreadable' && file.hash && old.hash === file.hash;
        const entry = known ? old : withoutReading(file, limits);
        if (entry) {
          entries.set(file.path, entry);
          done++;
        } else todo.push(file);
      }
    })(),
    slicer,
  );

  const parser = createParserHost(limits, options.signal);
  const ahead: Promise<FileEntry>[] = [];
  const one = async (file: TrackedFile): Promise<FileEntry> => {
    const bytes = await Promise.resolve().then(() => options.read(file.path, limits.maxFileBytes)).catch(() => null);
    return readEntry(file, bytes, previous.get(file.path), limits, parser, slicer);
  };
  try {
    for (let i = 0; i < todo.length; i++) {
      while (ahead.length < AHEAD && i + ahead.length < todo.length) {
        const next = one(todo[i + ahead.length]!);
        // An abort ends all of them at once, but only the first is being waited for. Node ends the process for the others.
        next.catch(() => {});
        ahead.push(next);
      }
      const entry = await ahead.shift()!;
      options.signal?.throwIfAborted();
      entries.set(entry.path, entry);
      done++;
    }
  } finally {
    await parser.dispose();
    // After an abort the others end too, and nobody waits for their errors.
    await Promise.allSettled(ahead);
  }

  const result = await runSliced(collect(entries, previous), slicer);
  options.onProgress?.({ done, total });
  return {
    ...result,
    stats: { ...result.stats, read: todo.length, refused, ms: Math.round(performance.now() - started) },
    problems: parser.failure ? [parser.failure] : [],
  };
}

function* collect(entries: Map<string, FileEntry>, previous: Map<string, FileEntry>): Steps<Pick<IndexResult, 'entries' | 'changed' | 'removed'> & { stats: Pick<IndexResult['stats'], 'files' | 'reused' | 'symbols' | 'skipped'> }> {
  const sorted: FileEntry[] = [];
  const changed: FileEntry[] = [];
  const skipped: Partial<Record<SkipReason, number>> = {};
  let symbols = 0;
  // Git lists files in this order already, which makes the sort cheap.
  for (const path of [...entries.keys()].sort(compare)) {
    yield;
    const entry = entries.get(path)!;
    sorted.push(entry);
    const old = previous.get(path);
    // An entry made from the path alone is new on every run when the caller gives no hashes.
    if (old !== entry && !(old && entry.skipped && JSON.stringify(old) === JSON.stringify(entry))) changed.push(entry);
    if (entry.skipped) skipped[entry.skipped] = (skipped[entry.skipped] ?? 0) + 1;
    symbols += entry.symbols.length;
  }
  const removed: string[] = [];
  for (const path of previous.keys()) {
    yield;
    if (!entries.has(path)) removed.push(path);
  }
  return { entries: sorted, changed, removed: removed.sort(compare), stats: { files: sorted.length, reused: sorted.length - changed.length, symbols, skipped } };
}

const MAX_DEPTH = 40;

/**
 * The list should come from Git, but it decides what gets read and shown to agents. Git allows a
 * backslash in a name, and Windows would take it for a separator: `..\..\secret.ts`.
 */
function isRepositoryPath(path: string): boolean {
  if (path.length > 1000 || /^[A-Za-z]:|[\\\p{Cc}\p{Zl}\p{Zp}]/u.test(path)) return false;
  const parts = path.split('/');
  return parts.length <= MAX_DEPTH && parts.every(part => part !== '' && part !== '.' && part !== '..');
}

/** Null when the content is needed. */
function withoutReading(file: TrackedFile, limits: IndexLimits): FileEntry | null {
  const language = languageOf(file.path);
  if (!language && !manifestKind(file.path)) return pathOnly(file, 'no_parser');
  if (isGeneratedPath(file.path)) return pathOnly(file, 'generated');
  if (file.size != null && file.size > limits.maxFileBytes) return pathOnly(file, 'too_large');
  return null;
}

function pathOnly(file: TrackedFile, skipped: SkipReason, hash = file.hash ?? null): FileEntry {
  return {
    path: file.path, hash, version: INDEX_VERSION, language: languageOf(file.path)?.name ?? null, parser: null,
    skipped, partial: false, symbols: [], headings: [], imports: [], uses: [],
  };
}

async function readEntry(
  file: TrackedFile,
  bytes: Uint8Array | null,
  old: FileEntry | undefined,
  limits: IndexLimits,
  parser: ParserHost,
  slicer: Slicer,
): Promise<FileEntry> {
  if (slicer.expired()) await slicer.pause();
  if (!bytes) return pathOnly(file, 'unreadable');
  if (bytes.byteLength > limits.maxFileBytes) return pathOnly(file, 'too_large');
  const hash = file.hash ?? blobHash(bytes);
  if (old?.version === INDEX_VERSION && old.skipped !== 'unreadable' && old.hash === hash) return old;
  const text = decodeText(bytes);
  if (text === null) return pathOnly(file, 'binary', hash);
  const language = languageOf(file.path);
  if (language && !isMarkdown(language.name) && (isGeneratedText(text) || isMinified(text))) return pathOnly(file, 'generated', hash);

  const outline = language?.grammar ? await parser.read(language.grammar, text) : null;
  // Read again next time: the fault was not in the file.
  const known = outline === 'failed' ? null : hash;
  return runSliced(parse({ path: file.path, hash: known }, text, typeof outline === 'string' ? null : outline, limits), slicer);
}

function* parse(file: { path: string; hash: string | null }, text: string, outline: Outline | null, limits: IndexLimits): Steps<FileEntry> {
  const language = languageOf(file.path);
  const manifest = readManifest(file.path, text);
  const out = new Collector(limits);
  let used: FileEntry['parser'] = null;
  let intro: string | null = null;
  let skill: FileEntry['skill'];
  const about = language && !isMarkdown(language.name) ? cleanComment(firstComment(text)) : '';
  if (outline) used = 'tree-sitter';
  else if (language) {
    const lines = text.split(/\r\n|\n|\r/);
    yield;
    if (isMarkdown(language.name)) {
      used = 'markdown';
      intro = yield* readMarkdown(lines, out);
      if (isSkillPath(file.path) || isRulePath(file.path)) skill = readSkill(file.path, lines);
    } else {
      used = 'lines';
      yield* readLines(lines, language.name, out);
      readUses(text, language.name, out);
      if (language.grammar) out.partial = true;
    }
  }
  return {
    path: file.path,
    hash: file.hash,
    version: INDEX_VERSION,
    language: language?.name ?? null,
    parser: used,
    skipped: language ? null : 'no_parser',
    partial: out.partial,
    symbols: out.symbols,
    headings: out.headings,
    imports: out.imports,
    uses: out.uses,
    ...outline,
    ...(about ? { about } : {}),
    ...(intro && /^readme\b/i.test(baseOf(file.path)) ? { intro } : {}),
    ...(manifest ? { manifest } : {}),
    ...(skill ? { skill } : {}),
  };
}

/** The id Git gives this content, so entries match whichever side computed the hash. */
export function blobHash(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
}
