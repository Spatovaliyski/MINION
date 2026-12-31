import { expect, it } from 'vitest';
import { skillOfPath } from '../skills.ts';

it.each([
  ['C:\\code\\.claude\\skills\\code-style\\SKILL.md', 'code-style'],
  ['.agents/skills/harness/SKILL.md', 'harness'],
  ['SKILL.md', null],
  ['./SKILL.md', null],
  ['/SKILL.md', null],
  ['.claude/skills/code-style/references/hooks.md', null],
  ['', null],
])('the skill of %s is %s', (path, skill) => expect(skillOfPath(path)).toBe(skill));
