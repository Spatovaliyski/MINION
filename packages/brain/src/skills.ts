import { compileGlob, GlobBudget } from './glob.ts';
import type { Steps } from './slices.ts';
import { compare, dirOf, joinPath, makeId, oneLine } from './text.ts';
import type { Feature, FileEntry, Skill } from './types.ts';

/** A folder around many features, such as `src/`, says nothing about which one is meant. */
const MAX_FEATURES_PER_MENTION = 3;
const MAX_SKILLS = 500;

/**
 * What a skill declares counts alone. Only without that do the paths in its text count, because
 * a text also names files as examples.
 */
export function* linkSkills(
  entries: readonly FileEntry[],
  features: readonly Feature[],
  owners: ReadonlyMap<string, readonly string[]>,
): Steps<{ skills: Skill[]; problems: string[] }> {
  const problems: string[] = [];
  const skills: Skill[] = [];
  const budget = new GlobBudget();
  const byName = new Map(features.flatMap(feature => [[feature.id, feature.id], [feature.name.toLowerCase(), feature.id]] as const));

  // Which features lie in a folder. A mention of a folder then costs one lookup.
  const byFolder = new Map<string, Set<string>>();
  for (const [path, ids] of owners) {
    yield;
    for (let dir = dirOf(path); dir !== ''; dir = dirOf(dir)) {
      const known = byFolder.get(dir) ?? new Set();
      byFolder.set(dir, known);
      for (const id of ids) known.add(id);
    }
  }

  for (const { path, skill } of entries) {
    if (!skill) continue;
    if (skills.length >= MAX_SKILLS) {
      problems.push(`Only the first ${MAX_SKILLS} skills are used`);
      break;
    }
    yield;
    const where = oneLine(path, 200);
    for (const problem of skill.problems) problems.push(`${where}: ${problem}`);
    const found = new Set<string>();
    const isDeclared = skill.globs.length > 0 || skill.features.length > 0;
    for (const name of skill.features) {
      const id = byName.get(name.toLowerCase());
      if (id) found.add(id);
      else problems.push(`${where}: there is no feature "${oneLine(name, 80)}"`);
    }
    for (const source of skill.globs) {
      const ids = yield* matching(source, owners, budget);
      if (ids.size === 0 && !budget.isUsedUp) problems.push(`${where}: "${oneLine(source, 80)}" matches no file of a feature`);
      for (const id of ids) found.add(id);
    }
    if (!isDeclared) {
      for (const mention of skill.mentions) {
        yield;
        let ids: Iterable<string> = [];
        if (mention.includes('*')) ids = yield* matching(mention, owners, budget);
        else {
          for (const base of ['', dirOf(path)]) {
            const target = joinPath(base, mention);
            const hit = target ? (owners.get(target) ?? byFolder.get(target)) : undefined;
            if (hit) {
              ids = hit;
              break;
            }
          }
        }
        const list = [...ids];
        if (list.length === 1 || (list.length <= MAX_FEATURES_PER_MENTION && list.length < features.length)) for (const id of list) found.add(id);
      }
    }
    skills.push({
      id: makeId('s', path),
      name: skill.name,
      description: skill.description,
      path,
      featureIds: [...found].sort(compare),
      linkedBy: found.size === 0 ? 'none' : isDeclared ? 'declared' : 'mentions',
    });
  }
  if (budget.isUsedUp) problems.unshift('The globs in the skills take too long to match, so some skills are not linked');
  return { skills, problems };
}

function* matching(source: string, owners: ReadonlyMap<string, readonly string[]>, budget: GlobBudget): Steps<Set<string>> {
  const found = new Set<string>();
  const glob = compileGlob(source);
  if (!glob || budget.isUsedUp) return found;
  let count = 0;
  for (const [path, ids] of owners) {
    if (++count % 16 === 0) yield;
    if (path.startsWith(glob.prefix) && budget.matches(glob, path)) for (const id of ids) found.add(id);
  }
  return found;
}
