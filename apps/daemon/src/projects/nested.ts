import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

/** A folder that only holds projects, or holds them in groups. Deeper ones are parts of something else. */
const MAX_DEPTH = 2;
const MAX_FOUND = 10;
/** The owner may have named a whole drive. */
const MAX_FOLDERS = 1000;

/** The repositories inside a folder that isn't one itself. Links are not followed. */
export const repositoriesIn = async (folder: string): Promise<string[]> => {
  const found: string[] = [];
  let level = [folder];
  let looked = 0;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const next: string[] = [];
    for (const parent of level) {
      const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        if (++looked > MAX_FOLDERS || found.length === MAX_FOUND) return found;
        const child = path.join(parent, entry.name);
        if (existsSync(path.join(child, '.git'))) found.push(child);
        else next.push(child);
      }
    }
    level = next;
  }
  return found;
};
