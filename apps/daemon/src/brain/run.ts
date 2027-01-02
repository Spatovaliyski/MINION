import { setTimeout as sleep } from 'node:timers/promises';
import { buildModel, FEATURES_FILE, indexFiles, INDEX_VERSION, searchRow, type FileEntry, type ProjectModel } from '@orc/brain';
import { MANUAL_FILES, type BrainStatus, type Id, type Reader, type Sha, type Store } from '@orc/contracts';
import type { BlobReader, CommittedFiles } from '@orc/git';
import { codeLanguage } from '../proposal/scan.ts';
import { looksSecret } from './secrets.ts';

/** One transaction. The files of a real project are small, so usually the number ends it and not the time. */
const BATCH_FILES = 100;
const BATCH_MS = 25;
/** Between two batches, for requests and live text. */
const PAUSE_MS = 5;
const MAX_FEATURES_BYTES = 512 * 1024;

/** The features file keeps its text here, so that a model can be built without asking Git. */
export type StoredEntry = FileEntry & { text?: string };

export const storedEntries = (read: Reader, projectId: Id): StoredEntry[] => read.brainEntries(projectId).map(({ entry }) => entry as StoredEntry);

/** Null when an earlier version of the app made the entries: they may look different, so they are only good for a new run. */
export const modelOf = async (projectName: string, entries: readonly StoredEntry[]): Promise<ProjectModel | null> => {
  if (entries.some(entry => entry.version !== INDEX_VERSION)) return null;
  return buildModel({ projectName, entries, featuresFile: entries.find(entry => entry.path === FEATURES_FILE)?.text ?? null });
};

const manualOf = (entries: readonly StoredEntry[]): BrainStatus['manual'] => {
  if (entries.some(({ path }) => (MANUAL_FILES as readonly string[]).includes(path))) return 'written';
  return entries.some(({ path, language, skipped }) => skipped !== 'generated' && codeLanguage(path, language) !== null) ? 'missing' : 'no_code';
};

export interface Job {
  projectId: Id;
  projectName: string;
  root: string;
  sha: Sha;
  signal: AbortSignal;
}

export interface Outcome {
  model: ProjectModel;
  /** For the owner. */
  problems: string[];
  manual: BrainStatus['manual'];
  stats: { files: number; read: number; changed: number; removed: number };
  /** Every path, and those whose content is another one than in the index before, or gone. */
  paths: { all: string[]; changed: string[] };
}

/**
 * Brings the stored index of one project to this commit. Nothing is written before everything
 * has been read. A run that ends while it writes leaves a mixture of both commits; each entry is
 * right for its own content, and the next run finds what is missing by the ids of the contents.
 */
export const updateIndex = async (store: Store, committed: CommittedFiles, { projectId, projectName, root, sha, signal: cancelled }: Job): Promise<Outcome> => {
  const files = await committed.list(root, sha);
  cancelled.throwIfAborted();
  const blobs = new Map(files.map(({ path, blob }) => [path, blob]));

  // The indexer lists a file it can't read by its path alone. When Git itself fails that would
  // empty the index without a word, so it has to end the run.
  const gitFailed = new AbortController();
  const signal = AbortSignal.any([cancelled, gitFailed.signal]);
  let reader: Promise<BlobReader> | null = null;
  const read = async (path: string, maxBytes: number): Promise<Uint8Array | null> => {
    if (looksSecret(path)) return null;
    try {
      return await (await (reader ??= committed.open(root))).read(blobs.get(path)!, maxBytes);
    } catch (error) {
      gitFailed.abort(error);
      throw error;
    }
  };

  const previous = storedEntries(store.read, projectId);
  const hashes = new Map(previous.map(({ path, hash }) => [path, hash]));
  try {
    const result = await indexFiles({
      files: files.map(({ path, blob, size }) => ({ path, hash: blob, size })),
      previous,
      read,
      signal,
    });
    const entries: StoredEntry[] = result.entries;
    const features = entries.find(entry => entry.path === FEATURES_FILE);
    // One that has not changed still has its text.
    if (features && features.text === undefined) {
      const bytes = await read(FEATURES_FILE, MAX_FEATURES_BYTES);
      if (bytes) features.text = new TextDecoder().decode(bytes);
    }
    const model = (await modelOf(projectName, entries))!;
    await save(store, projectId, result.changed, result.removed, signal);
    return {
      model,
      problems: [...result.problems, ...model.problems],
      manual: manualOf(entries),
      stats: { files: entries.length, read: result.stats.read, changed: result.changed.length, removed: result.removed.length },
      paths: { all: files.map(({ path }) => path), changed: [...files.filter(({ path, blob }) => hashes.has(path) && hashes.get(path) !== null && hashes.get(path) !== blob).map(({ path }) => path), ...result.removed] },
    };
  } finally {
    // Still opening when it failed: then there is nothing to close.
    await (reader as Promise<BlobReader> | null)?.then(open => open.close(), () => {});
  }
};

const save = async (store: Store, projectId: Id, changed: readonly StoredEntry[], removed: readonly string[], signal: AbortSignal): Promise<void> => {
  const total = removed.length + changed.length;
  let next = 0;
  while (next < total) {
    signal.throwIfAborted();
    store.tx(w => {
      const last = Math.min(next + BATCH_FILES, total);
      const end = performance.now() + BATCH_MS;
      do {
        const entry = changed[next - removed.length];
        w.saveBrainFiles(projectId, entry ? { changed: [{ path: entry.path, entry, words: searchRow(entry) }], removed: [] } : { changed: [], removed: [removed[next]!] });
        next++;
      } while (next < last && performance.now() < end);
    });
    await sleep(PAUSE_MS);
  }
  signal.throwIfAborted();
};
