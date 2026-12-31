import { compileGlob, GlobBudget } from './glob.ts';
import { readSkill } from './skill-file.ts';

/** Of a rule file. Its paths are at the top, so the rest of a longer one isn't needed. */
export const MAX_RULE_BYTES = 64 * 1024;

/** About a tenth of a second. It runs beside the requests of the page, and is only a hint. */
const MAX_WORK = 20_000_000;

export interface RuleFile {
  path: string;
  text: string;
}

/**
 * The rules that name one of the changed files, so what they say may no longer be true. Those that were
 * changed as well are left out: whoever did that has just looked at them. `changed`: both names of a
 * renamed file, because a rule may still name the old one.
 */
export function outdatedRules(rules: readonly RuleFile[], changed: readonly string[]): string[] {
  const touched = new Set(changed);
  const budget = new GlobBudget(MAX_WORK);
  return rules
    .filter(({ path, text }) => {
      if (touched.has(path)) return false;
      const { globs } = readSkill(path, text.replace(/^\uFEFF/, '').split(/\r?\n/));
      return globs.some(source => {
        const glob = compileGlob(source);
        return glob !== null && changed.some(file => budget.matches(glob, file));
      });
    })
    .map(({ path }) => path);
}
