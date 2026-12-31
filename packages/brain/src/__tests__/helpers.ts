import { indexFiles, type IndexOptions, type IndexResult } from '../indexer.ts';
import { modelSteps } from '../model.ts';
import { runNow } from '../slices.ts';
import type { FileEntry, ProjectModel } from '../types.ts';

export type Repo = Record<string, string | Uint8Array>;

export const bytesOf = (content: string | Uint8Array): Uint8Array => (typeof content === 'string' ? new TextEncoder().encode(content) : content);

export function indexRepo(repo: Repo, options: Partial<IndexOptions> = {}): Promise<IndexResult> {
  return indexFiles({
    files: Object.keys(repo).sort().map(path => ({ path })),
    read: async (path, max) => bytesOf(repo[path]!).subarray(0, max + 1),
    ...options,
  });
}

export async function entryOf(path: string, content: string | Uint8Array): Promise<FileEntry> {
  const { entries } = await indexRepo({ [path]: content });
  return entries[0]!;
}

/** `kind container.name`, short enough to compare whole lists. */
export const outline = (entry: FileEntry): string[] =>
  entry.symbols.map(({ kind, name, container }) => `${kind} ${container ? `${container}.` : ''}${name}`);

export async function modelOf(repo: Repo, featuresFile: string | null = null): Promise<ProjectModel> {
  const { entries } = await indexRepo(repo);
  return runNow(modelSteps({ projectName: 'Demo', entries, featuresFile }));
}
