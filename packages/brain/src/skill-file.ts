import { MAX_NAME } from './limits.ts';
import { readFields, splitList } from './front-matter.ts';
import { frontMatter } from './markdown.ts';
import { baseOf, dirOf, oneLine } from './text.ts';
import type { SkillSource } from './types.ts';

export const isSkillPath = (path: string): boolean => baseOf(path) === 'SKILL.md';

/** Rules of the repository for one area each. They are read as skills are, but only offered to work they fit. */
export const RULES_FOLDER = '.ai/rules';
export const isRulePath = (path: string): boolean => path.startsWith(`${RULES_FOLDER}/`) && path.endsWith('.md');

const MAX_MENTIONS = 200;
/** Of words with a slash. The rest of a very long file is not looked at. */
const MAX_WORDS = 3000;
const MAX_ITEMS = 50;

/**
 * Front matter: `name` and `description`, plus how to link the skill: `globs` (or `paths`) and
 * `features`, each a list or a comma-separated text. A broken file is still a skill, with a
 * problem the owner can read, because silently losing one is worse. A rule has to name its paths:
 * without them only its words could tell where it counts.
 */
export function readSkill(path: string, lines: readonly string[]): SkillSource {
  const problems: string[] = [];
  const { yaml, bodyLine } = frontMatter(lines);
  const fields = yaml === null ? {} : readFields(yaml);
  if (yaml === null) problems.push('No front matter');
  const text = (key: string, max: number): string => (typeof fields[key] === 'string' ? oneLine(fields[key], max) : '');
  const isRule = isRulePath(path);
  const name = text('name', MAX_NAME) || oneLine(isRule ? baseOf(path).slice(0, -'.md'.length) : baseOf(dirOf(path)) || 'skill', MAX_NAME);
  const description = text('description', 300);
  if (yaml !== null && description === '') problems.push('No description');
  const globs = [...list(fields['globs']), ...list(fields['paths'])];
  if (yaml !== null && isRule && globs.length === 0) problems.push('No paths');
  return {
    name,
    description,
    globs,
    features: list(fields['features']),
    mentions: mentionedPaths(lines.slice(bodyLine)),
    problems,
  };
}

function list(value: string | string[] | undefined): string[] {
  const items = Array.isArray(value) ? value : splitList(value ?? '');
  return items
    .map(item => item.trim())
    .filter(item => item !== '' && item.length <= 200)
    .slice(0, MAX_ITEMS);
}

/** Anything that looks like a path with a folder in it. Whether it exists is checked later. */
export function mentionedPaths(lines: readonly string[]): string[] {
  const found = new Set<string>();
  let words = 0;
  for (const line of lines) {
    if (!line.includes('/')) continue;
    for (const [token] of line.slice(0, 2000).matchAll(/[\w@.~*/-]+/g)) {
      if (!token.includes('/')) continue;
      if (++words > MAX_WORDS) return [...found];
      if (token.length < 3 || token.length > 200 || token.startsWith('//')) continue;
      // The dot can end a sentence. `src/` names a folder, `and/or` is left for the check whether it exists.
      const path = token.replace(/^(?:\.\/)+/, '').replace(/[./]+$/, '');
      if (path !== '') found.add(path);
      if (found.size >= MAX_MENTIONS) return [...found];
    }
  }
  return [...found];
}
