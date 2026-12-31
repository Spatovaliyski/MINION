import type { FeatureDef } from './features-file.ts';
import { compileGlob, type GlobBudget } from './glob.ts';
import type { Steps } from './slices.ts';
import { compare } from './text.ts';
import type { Feature, FeatureLink, FileEntry } from './types.ts';

export function* declaredFeatures(defs: readonly FeatureDef[], entries: readonly FileEntry[], budget: GlobBudget): Steps<Feature[]> {
  const features: Feature[] = [];
  for (const def of defs) {
    const files = new Set<string>();
    for (const glob of def.globs.map(compileGlob)) {
      if (!glob || budget.isUsedUp) continue;
      // Entries are sorted, so a glob that starts with a folder looks only at that folder.
      for (let i = firstAtLeast(entries, glob.prefix); i < entries.length; i++) {
        const { path } = entries[i]!;
        if (!path.startsWith(glob.prefix)) break;
        if (budget.matches(glob, path)) files.add(path);
        if (i % 16 === 0) yield;
      }
    }
    features.push({ ...def, source: 'declared', root: null, files: [...files].sort(compare) });
  }
  return features;
}

function firstAtLeast(entries: readonly FileEntry[], text: string): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (entries[middle]!.path < text) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Feature ids of every file. */
export function* featuresByFile(features: readonly Feature[]): Steps<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  for (const feature of features) {
    for (const path of feature.files) {
      yield;
      const list = map.get(path);
      if (list) list.push(feature.id);
      else map.set(path, [feature.id]);
    }
  }
  return map;
}

/** A file that two declared features share doesn't make them depend on each other. */
export function* linkFeatures(imports: ReadonlyMap<string, readonly string[]>, owners: ReadonlyMap<string, readonly string[]>): Steps<FeatureLink[]> {
  const counts = new Map<string, FeatureLink>();
  for (const [path, targets] of imports) {
    yield;
    const from = owners.get(path) ?? [];
    if (from.length === 0) continue;
    const reached = new Set<string>();
    for (const target of targets) {
      const to = owners.get(target) ?? [];
      if (!to.some(id => from.includes(id))) for (const id of to) reached.add(id);
    }
    for (const a of from) {
      for (const b of reached) {
        const link = counts.get(`${a} ${b}`);
        if (link) link.files++;
        else counts.set(`${a} ${b}`, { from: a, to: b, files: 1 });
      }
    }
  }
  return [...counts.values()].sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to));
}
